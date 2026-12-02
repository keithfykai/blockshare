// Moderation tool for BlockShare (Admin SDK, bypasses the security rules).
//
// Blocks are self-governing, so this is the escape hatch for what residents can't fix
// themselves: a squatted block (sock-puppet members), an abusive block name, or stray data.
//
//   node scripts/admin.js --project <id> <command> [args]
//
// Commands:
//   show-block <postal>              Print the block, its members and open invites
//   rename-block <postal> <name...>  Change a block's display name
//   remove-member <uid>              Remove a resident: tombstone the profile, free the slot,
//                                    unlist their items, close their pending requests, delete
//                                    their invites and disable their login (safe to re-run)
//   list-unverified                  Residents who haven't confirmed their email yet
//   sweep-orphan-messages            Delete chat messages whose request no longer exists
//                                    (left behind by older app versions)
//
// Against the emulators, set FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST and pass
// --project demo-blockshare. Against production, authenticate with
// `gcloud auth application-default login` (or GOOGLE_APPLICATION_CREDENTIALS) as a project owner.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

export function adminTools({ db, auth }) {
  async function showBlock(postal) {
    const block = await db.doc(`blocks/${postal}`).get();
    if (!block.exists) throw new Error(`No block ${postal}`);
    const users = await db.collection('users').where('block_id', '==', postal).get();
    const invites = await db.collection(`blocks/${postal}/invites`).get();
    return {
      block: block.data(),
      members: users.docs.filter((d) => !d.data().deleted).map((d) => ({ uid: d.id, name: d.data().name, created_at: d.data().created_at?.toDate?.() })),
      invites: invites.docs.map((d) => ({ code: d.id, created_by: d.data().created_by, created_at: d.data().created_at?.toDate?.() })),
    };
  }

  async function renameBlock(postal, name) {
    const n = String(name ?? '').trim();
    if (!n || n.length > 80) throw new Error('Block name must be 1–80 characters');
    const ref = db.doc(`blocks/${postal}`);
    if (!(await ref.get()).exists) throw new Error(`No block ${postal}`);
    await ref.update({ name: n });
  }

  /** Commit many writes in batches of 400 (a batch holds at most 500). */
  async function commitAll(writes) {
    for (let i = 0; i < writes.length; i += 400) {
      const batch = db.batch();
      writes.slice(i, i + 400).forEach((w) => w(batch));
      await batch.commit();
    }
  }

  /** Safe to re-run: a second run skips the tombstone and finishes any cleanup left over. */
  async function removeMember(uid) {
    const userRef = db.doc(`users/${uid}`);
    const blockId = await db.runTransaction(async (t) => {
      const u = await t.get(userRef);
      if (!u.exists) throw new Error(`No resident ${uid}`);
      if (!u.data().deleted) {
        const blockRef = db.doc(`blocks/${u.data().block_id}`);
        const block = await t.get(blockRef);
        t.update(blockRef, { memberCount: Math.max(0, (block.data()?.memberCount ?? 1) - 1) });
        t.set(userRef, { block_id: u.data().block_id, name: '', unit: '', bio: '', deleted: true, created_at: u.data().created_at });
      }
      return u.data().block_id;
    });
    const writes = [];
    for (const it of (await db.collection('items').where('owner_id', '==', uid).where('deleted', '==', false).get()).docs) {
      writes.push((b) => b.update(it.ref, { deleted: true, available: false, photo_id: null, bookings: [], updated_at: FieldValue.serverTimestamp() }));
      if (it.data().photo_id) writes.push((b) => b.delete(db.doc(`photos/${it.data().photo_id}`)));
    }
    for (const [field, status] of [['borrower_id', 'cancelled'], ['lender_id', 'declined']]) {
      for (const r of (await db.collection('requests').where(field, '==', uid).where('status', '==', 'pending').get()).docs) {
        writes.push((b) => b.update(r.ref, { status, updated_at: FieldValue.serverTimestamp() }));
      }
    }
    // the rules already refuse their codes; deleting them keeps show-block honest
    for (const inv of (await db.collection(`blocks/${blockId}/invites`).where('created_by', '==', uid).get()).docs) {
      writes.push((b) => b.delete(inv.ref));
    }
    await commitAll(writes);
    await auth.updateUser(uid, { disabled: true }).catch(() => {});
  }

  /** Residents (active profile) whose email isn't verified yet: they see the verify screen. */
  async function listUnverified() {
    const out = [];
    let pageToken;
    do {
      const page = await auth.listUsers(1000, pageToken);
      for (const u of page.users.filter((x) => !x.emailVerified)) {
        const p = await db.doc(`users/${u.uid}`).get();
        if (p.exists && !p.data().deleted) out.push({ uid: u.uid, email: u.email, block_id: p.data().block_id, name: p.data().name });
      }
      pageToken = page.pageToken;
    } while (pageToken);
    return out;
  }

  async function sweepOrphanMessages() {
    const msgs = await db.collectionGroup('messages').get();
    const exists = new Map();
    let removed = 0;
    let batch = db.batch();
    let pending = 0;
    for (const m of msgs.docs) {
      const parent = m.ref.parent.parent;
      if (!parent) continue;
      if (!exists.has(parent.path)) exists.set(parent.path, (await parent.get()).exists);
      if (exists.get(parent.path)) continue;
      batch.delete(m.ref);
      removed++;
      if (++pending === 400) { await batch.commit(); batch = db.batch(); pending = 0; }
    }
    if (pending) await batch.commit();
    return removed;
  }

  return { showBlock, renameBlock, removeMember, sweepOrphanMessages, listUnverified };
}

const USAGE = 'Usage: node scripts/admin.js --project <id> <show-block|rename-block|remove-member|list-unverified|sweep-orphan-messages> [args]';

async function main(argv) {
  const i = argv.indexOf('--project');
  if (i < 0 || !argv[i + 1]) throw new Error(USAGE);
  const projectId = argv[i + 1];
  const [cmd, ...args] = argv.filter((_, k) => k !== i && k !== i + 1);
  const app = initializeApp({ projectId });
  const tools = adminTools({ db: getFirestore(app), auth: getAuth(app) });
  switch (cmd) {
    case 'show-block': console.log(JSON.stringify(await tools.showBlock(args[0]), null, 2)); break;
    case 'rename-block': await tools.renameBlock(args[0], args.slice(1).join(' ')); console.log('Renamed.'); break;
    case 'remove-member': await tools.removeMember(args[0]); console.log('Removed.'); break;
    case 'list-unverified': console.log(JSON.stringify(await tools.listUnverified(), null, 2)); break;
    case 'sweep-orphan-messages': console.log(`Deleted ${await tools.sweepOrphanMessages()} orphaned message(s).`); break;
    default: throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
}
