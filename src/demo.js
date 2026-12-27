import { randomBytes } from 'node:crypto';
import { defaultToday, nowIso } from './clock.js';
import { finishSeed, withTransaction } from './db.js';
import { toCentavos } from './money.js';
import { slotsUntil } from './schedule.js';
import { inserter, seedAccounts } from './seed.js';
import { writeAllocations, writeLabels } from './services/entries.js';
import { addDaysIso } from './validators.js';

// Everything here is made up. Days are counted back from the day the database is created,
// so the demo always looks like a cattery in the middle of its work.

const REARING = [
  { age: 28, type: 'Deworming', title: 'Deworming Dose #1' },
  { age: 42, type: 'Deworming', title: 'Deworming Dose #2' },
  { age: 56, type: 'Vaccination', title: '4-in-1 Core Vaccine #1' },
  { age: 70, type: 'Deworming', title: 'Deworming Dose #3' },
  { age: 84, type: 'Vaccination', title: '4-in-1 Core Booster #2' }
];
const PAYMENT_CATEGORY = { 'Reservation Fee': 'Reservation Fee', Installment: 'Installment', 'Full Balance': 'Full Payment' };
const CLINIC = 'Demo Veterinary Clinic';
const PET_SHOP = 'Demo Pet Supply';
const roundTo = (value, step) => Math.round(value / step) * step;

/**
 * Collects a cattery's records in any order. `finish` stores them from oldest to newest, the
 * way they would have been entered, so the change log and the lists read naturally.
 */
function openCattery(db, ownerId) {
  const insert = inserter(db);
  const today = defaultToday(db);
  const now = nowIso(db);
  const date = (ago) => addDaysIso(today, -ago);
  const stamp = (ago, time = '12:00') => (ago <= 0 ? now : `${date(ago)}T${time}:00.000Z`);
  const accounts = Object.fromEntries(
    db.prepare('SELECT id, name FROM accounts WHERE owner_id = ?').all(ownerId).map((a) => [a.name, { id: a.id, kind: a.name }])
  );
  const cats = [];
  const events = [];
  const at = (ago, run) => events.push({ ago, run });

  function audit(ago, entityType, entityId, action, after, { before = null, note = '' } = {}) {
    insert('audit_logs', {
      owner_id: ownerId, entity_type: entityType, entity_id: entityId, action,
      before_json: before && JSON.stringify(before), after_json: JSON.stringify(after), note, created_at: stamp(ago)
    });
  }

  function addCat({ born, released = null, group = null, ...cat }) {
    const created = stamp(cat.status === 'Adult' ? 300 : born - 1);
    const id = insert('cats', {
      cat_code: `CAT-${2001 + db.prepare('SELECT COUNT(*) AS n FROM cats').get().n}`,
      owner_id: ownerId,
      placeholder_label: `Photo Placeholder — ${cat.name} · ${cat.color} ${cat.breed_name}`,
      ...cat,
      birth_date: date(born),
      created_at: created,
      updated_at: created
    });
    const entry = { id, name: cat.name, born, released, adult: cat.status === 'Adult' };
    cats.push(entry);
    if (group) insert('cat_group_members', { group_id: group, cat_id: id });
    return entry;
  }

  function addGroup(name, notes, ago, members = []) {
    const id = insert('cat_groups', { owner_id: ownerId, group_name: name, notes, created_at: stamp(ago) });
    for (const cat of members) insert('cat_group_members', { group_id: id, cat_id: cat.id });
    return id;
  }

  function addAccount(name, kind, opening) {
    accounts[name] = { id: insert('accounts', { owner_id: ownerId, name, kind, opening_php: opening, created_at: stamp(300) }), kind };
  }

  function setAccount(name, opening, lowBalance = null) {
    db.prepare('UPDATE accounts SET opening_php = ?, low_balance_php = ? WHERE id = ?').run(opening, lowBalance, accounts[name].id);
  }

  // The cats eating at home that day: adults, and kittens from four weeks old until handover
  const catsAtHome = (ago) => cats.filter((c) => c.adult || (c.born - ago >= 28 && (c.released === null || c.released < ago)));

  /** Writes an entry straight away. Use `spend` or `earn` to queue one. */
  function writeEntry(ago, { type = 'Expense', account, amount, category, cats: shared = [], group = null, labels = [], planned = null, voided = '', time = '', payee = '', place = '', description = '' }) {
    const mode = group ? 'Group of Cats' : shared === 'all' ? 'All Cats' : shared.length > 0 ? 'One Cat' : 'Unassigned';
    const catIds = (shared === 'all' ? catsAtHome(ago) : shared).map((c) => c.id);
    const value = {
      tx_type: type, amount_php: amount, category, payment_method: accounts[account].kind, account_id: accounts[account].id,
      payee, tx_date: date(ago), tx_time: ago === 0 ? '' : time, place, description, grouping_mode: mode, group_id: group
    };
    const id = insert('transactions', {
      owner_id: ownerId, ...value, planned_id: planned, is_void: voided ? 1 : 0, void_reason: voided,
      created_at: stamp(ago, time || '12:00'), updated_at: stamp(ago, time || '12:00')
    });
    writeAllocations(db, id, toCentavos(amount), catIds);
    writeLabels(db, id, labels);
    return { id, value };
  }

  function spend(ago, entry) {
    at(ago, () => {
      const { id, value } = writeEntry(ago, entry);
      audit(ago, 'transaction', id, 'CREATE', value);
      if (entry.voided) audit(ago, 'transaction', id, 'VOID', { is_void: 1, void_reason: entry.voided }, { before: { is_void: 0 } });
    });
  }
  const earn = (ago, entry) => spend(ago, { type: 'Income', ...entry });

  /** The same purchase every `every` days, going back from `last` days ago. */
  function repeat(last, every, until, entryFor) {
    for (let ago = last, i = 0; ago <= until; ago += every, i++) spend(ago, entryFor(ago, i));
  }

  function move(ago, from, to, amount, note, debt = null) {
    at(ago, () => insert('money_moves', {
      owner_id: ownerId, kind: debt ? 'Debt' : 'Transfer', amount_php: amount,
      from_account_id: from && accounts[from].id, to_account_id: to && accounts[to].id,
      debt_id: debt?.id ?? null, debt_effect: debt?.effect ?? null, tx_date: date(ago), note, created_at: stamp(ago)
    }));
  }

  function health(ago, cat, type, title, notes, dueIn = null) {
    at(ago, () => insert('health_logs', {
      cat_id: cat.id, owner_id: ownerId, log_type: type, title, administered_date: date(ago),
      next_due_date: dueIn === null ? null : date(-dueIn), notes, created_at: stamp(ago)
    }));
  }

  /** One buyer from reservation to handover, or to a cancellation. */
  function reserve(cat, r) {
    const status = r.cancelled ? 'Cancelled' : r.done ? 'Completed' : 'Confirmed';
    let reservationId;
    at(r.reserved, () => {
      reservationId = insert('reservations', {
        owner_id: ownerId, cat_id: cat.id, buyer_name: r.buyer, buyer_contact: r.contact,
        agreed_price_php: r.price, reservation_fee_php: r.fee, payment_plan: r.plan || 'Full', status,
        reserved_at: date(r.reserved), release_date: date(r.release), release_time: r.time || '11:00 AM',
        meetup_location: r.place, meetup_notes: r.notes || '',
        cancelled_at: r.cancelled ? stamp(r.cancelled.ago) : null, cancellation_reason: r.cancelled?.reason || '',
        refunded_amount_php: r.cancelled ? r.fee : 0,
        created_at: stamp(r.reserved), updated_at: stamp(r.cancelled?.ago ?? (r.done ? r.release : r.reserved))
      });
      audit(r.reserved, 'reservation', reservationId, 'CREATE', {
        cat_id: cat.id, buyer_name: r.buyer, agreed_price_php: r.price, reservation_fee_php: r.fee
      });
    });

    const pay = (ago, kind, amount, method, notes, verified = true) => at(ago, () => {
      const txId = verified ? writeEntry(ago, {
        type: 'Income', account: method, amount, category: PAYMENT_CATEGORY[kind], cats: [cat],
        description: `${kind} for ${cat.name} (${r.buyer})`
      }).id : null;
      const id = insert('reservation_payments', {
        reservation_id: reservationId, owner_id: ownerId, payment_kind: kind, amount_php: amount, payment_method: method,
        paid_date: date(ago), verified: verified ? 1 : 0, verified_at: verified ? stamp(ago) : null,
        linked_transaction_id: txId, notes, created_at: stamp(ago)
      });
      if (verified) {
        audit(ago, 'reservation_payment', id, 'VERIFY_PAYMENT', { reservation_id: reservationId, amount_php: amount, linked_transaction_id: txId });
      }
    });

    pay(r.reserved, 'Reservation Fee', r.fee, r.feeMethod || 'GCash', 'Initial reservation fee', !r.feePending);
    let paid = r.fee;
    for (const [ago, amount, method] of r.installments || []) {
      pay(ago, 'Installment', amount, method, 'Installment');
      paid += amount;
    }

    if (r.cancelled) {
      at(r.cancelled.ago, () => {
        const { id } = writeEntry(r.cancelled.ago, {
          account: r.feeMethod || 'GCash', amount: r.fee, category: 'Refund', cats: [cat],
          description: `Reservation refund for ${cat.name} (${r.buyer})`
        });
        audit(r.cancelled.ago, 'reservation', reservationId, 'REFUND_CANCEL',
          { status: 'Cancelled', cat_status: 'Available', refunded_amount_php: r.fee, refund_tx_id: id },
          { before: { status: 'Confirmed', cat_status: 'Reserved' }, note: r.cancelled.reason });
      });
    }
    if (!r.done) return;
    if (r.price > paid) pay(r.release, 'Full Balance', r.price - paid, r.balanceMethod || 'Bank Transfer', 'Settled at handover');
    spend(r.release, {
      account: 'GCash', amount: 650, category: 'Buyer Freebies', cats: [cat], time: '09:30', payee: PET_SHOP,
      description: `Starter kit for ${cat.name}: carrier pad, kibble and a toy`
    });
    at(r.release, () => audit(r.release, 'reservation', reservationId, 'COMPLETE_HANDOVER',
      { status: 'Completed', cat_status: 'Rehomed', release_date: date(r.release) }, { before: { status: 'Confirmed' } }));
  }

  /** A litter with its group, health schedule, vet visits, papers and buyers. */
  function raiseLitter({ born, mother, father, notes, papers, diet, kittens }) {
    const month = new Date(`${date(born)}T00:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    const group = addGroup(`${month} Litter`, notes, born - 1);
    const done = (type) => REARING.filter((step) => step.type === type && step.age <= born).length;
    const [shots, doses] = [done('Vaccination'), done('Deworming')];

    const litter = kittens.map(({ sale, cancelledSale, shared, ...kitten }) => {
      const status = !sale ? 'Available' : sale.done ? 'Rehomed' : 'Reserved';
      const cat = addCat({
        ...kitten, born, group, status, released: sale?.done ? sale.release : null,
        mother_id: mother.id, father_id: father.id, mother_label: mother.label, father_label: father.label,
        pedigree_info: `${mother.name} × ${father.name}`, diet, registration_papers: papers,
        vaccination_summary: shots === 2 ? '2x 4-in-1 Core Vaccine completed' : '1st 4-in-1 completed; 2nd booster scheduled',
        deworming_summary: `${doses}x Dewormed`,
        ...(shared ? { share_token: shared === true ? randomBytes(16).toString('hex') : shared, share_enabled: 1, shared_at: stamp(Math.max(0, born - 63)) } : {})
      });
      for (const [i, step] of REARING.entries()) {
        if (step.age > born) continue;
        const next = REARING.slice(i + 1).find((s) => s.type === step.type);
        // Only the newest record carries a due date; the earlier ones were followed up
        health(born - step.age, cat, step.type, step.title, 'No reaction observed', next && next.age > born ? next.age - born : null);
      }
      if (sale?.done) health(sale.release + 1, cat, 'Vet Checkup', 'Pre-release checkup', 'Cleared for handover');
      if (cancelledSale) reserve(cat, { price: kitten.price_php, ...cancelledSale });
      if (sale) reserve(cat, { price: kitten.price_php, ...sale });
      return cat;
    });

    const visit = (age, amount, category, description, extra) => {
      if (age <= born) spend(born - age, { account: 'Bank Transfer', amount, category, group, cats: litter, description, time: '10:20', ...extra });
    };
    spend(born + 24, {
      account: 'Cash', amount: 1500, category: 'Vet Care', cats: [mother], time: '10:20', place: CLINIC, payee: CLINIC,
      description: `${mother.name}: prenatal ultrasound and vitamins`
    });
    visit(56, 750 * litter.length, 'Vet Care', 'First 4-in-1 shots and deworming', { place: CLINIC, payee: CLINIC });
    visit(63, 450 * litter.length, 'Registration Papers', 'Litter registration and pedigree copies', { payee: 'Demo Cat Registry' });
    visit(84, 700 * litter.length, 'Vet Care', 'Second 4-in-1 boosters', { place: CLINIC, payee: CLINIC });
    return litter;
  }

  function finish() {
    events.sort((a, b) => b.ago - a.ago);
    for (const event of events) event.run();
  }

  const row = (table, values) => insert(table, { owner_id: ownerId, ...values });
  /** An entry as templates and planned payments store it. */
  const savedEntry = ({ account, amount = null, category, description = '', payee = '', place = '', labels = [], group = null, mode = 'Unassigned' }) => JSON.stringify({
    tx_type: 'Expense', amount_php: amount, category, payment_method: accounts[account].kind, account_id: accounts[account].id,
    payee, place, description, grouping_mode: mode, group_id: group, cat_id: null, label_ids: labels
  });

  return {
    today, date, stamp, addCat, addGroup, addAccount, setAccount, catsAtHome, spend, earn, repeat, move, health, raiseLitter, row, savedEntry, finish, insert
  };
}

const adult = (extra) => ({
  status: 'Adult', unknown_fields: JSON.stringify(['price']),
  vaccination_summary: 'Complete 4-in-1 + Anti-Rabies', deworming_summary: 'Quarterly deworming completed',
  registration_papers: 'Pedigree papers on file', diet: 'Indoor adult kibble + wet food', ...extra
});
const parent = (cat, breed) => ({ ...cat, label: `${cat.name} (${breed})` });
const buyer = (name, number) => ({ buyer: name, contact: `0900 000 ${String(number).padStart(4, '0')}` });

/** Hannah: the larger home, with three litters sold, one ready to go and one growing up. */
function seedHannah(db, ownerId) {
  const c = openCattery(db, ownerId);
  c.setAccount('GCash', 14000, 3000);
  c.setAccount('Bank Transfer', 62000);
  c.setAccount('Cash', 8000);
  c.addAccount('Savings', 'Bank Transfer', 15000);

  const label = (name, color) => c.row('labels', { name, color });
  const show = label('Cat Show', '#2F6DB0');
  const emergency = label('Emergency', '#B0406A');
  const nursery = label('Kitten Care', '#728F2E');

  const kiki = parent(c.addCat(adult({
    name: 'Kiki', breed_name: 'Scottish Fold', color: 'Lilac Tabby', sex: 'Female', born: 1130,
    mother_label: 'Miso (Scottish Straight)', father_label: 'Haru (British Shorthair)', pedigree_info: 'Registered dam',
    personality: 'Gentle, attentive mother with calm indoor temperament.', diet: 'Mother & kitten kibble + steamed chicken breast',
    medical_notes: 'Private note: Healthy weight and regular dental checks.'
  })), 'Scottish Fold');
  const mochi = parent(c.addCat(adult({
    name: 'Mochi', breed_name: 'British Shorthair', color: 'Cream', sex: 'Female', born: 1040,
    mother_label: 'Yuki (British Shorthair)', father_label: 'Barley (British Shorthair)', pedigree_info: 'Registered dam',
    personality: 'Quiet and dignified; likes to supervise from the window.',
    medical_notes: 'Private note: Expecting. Weekly weight check until the litter arrives.'
  })), 'British Shorthair');
  const truffle = parent(c.addCat(adult({
    name: 'Truffle', breed_name: 'Munchkin', color: 'Cinnamon Calico', sex: 'Female', born: 890,
    unknown_fields: JSON.stringify(['price', 'mother', 'father']), pedigree_info: 'Standard-legged Munchkin dam',
    personality: 'Talkative at breakfast, relaxed with the kittens.', medical_notes: 'Private note: First litter, no complications.'
  })), 'Munchkin');
  const otis = parent(c.addCat(adult({
    name: 'Otis', breed_name: 'Munchkin', color: 'Blue & White Bicolor', sex: 'Male', born: 1205,
    unknown_fields: JSON.stringify(['price', 'mother', 'father']), pedigree_info: 'Short-legged Munchkin sire',
    personality: 'Playful, curious, affectionate with visitors.', medical_notes: 'Private note: Annual CBC normal.'
  })), 'Munchkin');
  const bruno = parent(c.addCat(adult({
    name: 'Bruno', breed_name: 'British Shorthair', color: 'Blue Solid', sex: 'Male', born: 1310,
    mother_label: 'Opal (British Shorthair)', father_label: 'Winston (British Shorthair)', pedigree_info: 'Registered sire',
    personality: 'Easygoing; naps through most of the day.', medical_notes: 'Private note: Watch his weight, 6.4 kg at last visit.'
  })), 'British Shorthair');
  const adults = [kiki, mochi, truffle, otis, bruno];
  c.addGroup('Breeding Cats', 'Adults who live here all year.', 299, adults);

  c.raiseLitter({
    born: 295, mother: kiki, father: bruno, notes: 'All three went to their new homes.',
    papers: 'Clinic Vaccination Card + Pedigree Copy', diet: 'Kitten kibble + wet pouches',
    kittens: [
      { name: 'Churro', breed_name: 'Scottish Fold', color: 'Brown Tabby', sex: 'Male', price_php: 22000, personality: 'Brave climber who sleeps anywhere warm.',
        sale: { ...buyer('Bea Santos', 1), reserved: 222, release: 200, fee: 4000, place: 'Vertis North', done: true } },
      { name: 'Latte', breed_name: 'Scottish Straight', color: 'Lilac', sex: 'Female', price_php: 17000, personality: 'Soft-voiced and patient with children.',
        sale: { ...buyer('Marco Villanueva', 2), reserved: 215, release: 196, fee: 3500, plan: 'Installment', installments: [[206, 6500, 'GCash']], balanceMethod: 'Cash', place: 'UP Town Center Katipunan', done: true } },
      { name: 'Dango', breed_name: 'Scottish Fold', color: 'Cream Tabby', sex: 'Male', price_php: 21500, personality: 'Follows people from room to room.',
        sale: { ...buyer('Trisha Lim', 3), reserved: 207, release: 191, fee: 4000, place: 'Vertis North', time: '3:00 PM', done: true } }
    ]
  });

  c.raiseLitter({
    born: 215, mother: mochi, father: bruno, notes: 'Four strong kittens, all rehomed.',
    papers: 'Clinic Vaccination Card + Pedigree Copy', diet: 'Kitten kibble + wet pouches',
    kittens: [
      { name: 'Peanut', breed_name: 'British Shorthair', color: 'Fawn', sex: 'Male', price_php: 19000, personality: 'First to the food bowl, first to purr.',
        sale: { ...buyer('Paolo Garcia', 4), reserved: 142, release: 121, fee: 4000, place: 'Vertis North', done: true } },
      { name: 'Nori', breed_name: 'British Shorthair', color: 'Black', sex: 'Female', price_php: 18500, personality: 'Thoughtful and a little shy at first.',
        sale: { ...buyer('Camille Tan', 5), reserved: 133, release: 112, fee: 3500, plan: 'Installment', installments: [[126, 5000, 'GCash'], [119, 5000, 'GCash']], place: 'Ortigas Center', done: true } },
      { name: 'Toffee', breed_name: 'British Shorthair', color: 'Cinnamon', sex: 'Female', price_php: 19500, personality: 'Lap cat in training.',
        sale: { ...buyer('Jerome Aquino', 6), reserved: 129, release: 117, fee: 4000, balanceMethod: 'Cash', place: 'UP Town Center Katipunan', done: true } },
      { name: 'Olive', breed_name: 'British Shorthair', color: 'Blue', sex: 'Female', price_php: 20000, personality: 'Neat, tidy and fond of boxes.',
        sale: { ...buyer('Nicole Ramos', 7), reserved: 118, release: 98, fee: 4000, place: 'Vertis North', done: true } }
    ]
  });

  const ready = c.raiseLitter({
    born: 102, mother: kiki, father: bruno, notes: 'Three sturdy kittens, litter-trained at 5 weeks.',
    papers: 'Clinic Vaccination Card + Pedigree Copy', diet: 'Kitten kibble + wet pouches',
    kittens: [
      { name: 'Pudding', breed_name: 'Scottish Straight', color: 'Cream Bicolor', sex: 'Female', price_php: 19500, shared: true,
        personality: 'Loves feather wands, settles quickly on laps, litter-box consistent.', medical_notes: 'Private note: Clear ear check; ready for release.',
        cancelledSale: { ...buyer('Kevin Ocampo', 8), reserved: 24, release: 6, fee: 3000, place: 'Vertis North', cancelled: { ago: 13, reason: 'Buyer is moving to a home that does not allow pets.' } } },
      { name: 'Matcha', breed_name: 'Scottish Fold', color: 'Silver Shaded', sex: 'Male', price_php: 23000,
        personality: 'Calm observer, enjoys afternoon window naps and gentle brushing.', medical_notes: 'Private note: Mild tear staining monitored; normal appetite.',
        sale: { ...buyer('Rafael Mendoza', 9), reserved: 10, release: -2, time: '2:30 PM', fee: 5000, plan: 'Installment', installments: [[3, 8000, 'Bank Transfer']],
          place: 'UP Town Center Katipunan', notes: 'Balance payable by bank transfer or cash at meetup.' } },
      { name: 'Sesame', breed_name: 'Scottish Straight', color: 'Blue Solid', sex: 'Male', price_php: 17500,
        personality: 'Bold and friendly; greets every guest at the door.', medical_notes: 'Private note: Handed over healthy.',
        sale: { ...buyer('Daniela Morales', 10), reserved: 24, release: 8, fee: 3500, place: 'Vertis North', notes: 'Smooth handover completed.', done: true } }
    ]
  });

  const growing = c.raiseLitter({
    born: 68, mother: truffle, father: otis, notes: 'Still completing the 3-month rearing period.',
    papers: 'Pending final booster before release', diet: 'Mother & kitten mousse',
    kittens: [
      { name: 'Biscuit', breed_name: 'Munchkin', color: 'Cinnamon Calico', sex: 'Female', price_php: 20000, shared: 'de300000000000000000000000000001',
        personality: 'Curious and vocal at mealtime.', medical_notes: 'Private note: Under 90 days, hold until 3 months old.' },
      { name: 'Waffles', breed_name: 'Munchkin', color: 'Golden Tabby', sex: 'Male', price_php: 18000,
        personality: 'Affectionate sleeper; purrs immediately when picked up.', medical_notes: 'Private note: Under 90 days, hold until 3 months old.',
        sale: { ...buyer('Andrea Cruz', 11), reserved: 4, release: -24, time: '10:30 AM', fee: 4000, feePending: true, place: 'Vertis North', notes: 'Checking the GCash reference before confirming.' } },
      { name: 'Maple', breed_name: 'Munchkin', color: 'Blue Cream', sex: 'Female', price_php: 19000,
        personality: 'Tiny explorer who tests every shelf.', medical_notes: 'Private note: Smallest of the litter, gaining well.' }
    ]
  });
  const kittensHome = [ready[0], ready[1], ...growing];
  c.addGroup('Kitten Room', 'Kittens at home right now.', 60, kittensHome);

  // Adult care
  for (const cat of [kiki, mochi, truffle]) c.health(150, cat, 'Vaccination', 'Annual 4-in-1 Booster', 'Up to date');
  c.health(360, kiki, 'Vaccination', 'Annual Anti-Rabies', 'Booked with the clinic', 5);
  c.health(367, otis, 'Vaccination', 'Annual Anti-Rabies', 'Missed the first appointment', -2);
  c.health(180, bruno, 'Vet Checkup', 'Weight and dental check', 'Smaller dinner portions advised');
  c.health(9, mochi, 'Vet Checkup', 'Prenatal ultrasound', 'At least three kittens seen', 12);
  for (const cat of adults) c.health(62, cat, 'Deworming', 'Quarterly Deworming', 'Whole house treated', 29);

  // Regular shopping. Amounts follow the number of cats at home that day.
  const heads = (ago) => c.catsAtHome(ago).length;
  c.repeat(11, 28, 298, (ago) => ({
    account: 'Bank Transfer', amount: roundTo(1150 + heads(ago) * 125, 10), category: 'Food - Dry', cats: 'all', time: '15:40', payee: PET_SHOP, description: 'Kitten and adult kibble, monthly sacks'
  }));
  c.repeat(4, 14, 298, (ago, i) => ({
    account: 'GCash', amount: roundTo(560 + heads(ago) * 72 + (i % 3) * 35, 5), category: 'Food - Wet', cats: 'all', time: '16:45', payee: PET_SHOP, description: 'Wet food pouches'
  }));
  c.repeat(0, 34, 298, (ago, i) => ({
    account: 'Cash', amount: 285 + (i % 4) * 45, category: 'Food - Treats', cats: 'all', time: '10:05', payee: PET_SHOP, description: 'Freeze-dried treats'
  }));
  c.repeat(16, 30, 298, (ago, i) => ({
    account: 'GCash', amount: 560 + (i % 3) * 65, category: 'Cleaning Supplies', time: '09:20', payee: 'Demo Home Supply', description: 'Pet-safe disinfectant, wipes and trash bags'
  }));
  c.repeat(27, 52, 298, (ago, i) => ({
    account: 'GCash', amount: 480 + (i % 2) * 170, category: 'Grooming Items', cats: 'all', time: '13:15', payee: PET_SHOP, description: i % 2 ? 'Brushes and nail clippers' : 'Shampoo and ear cleaner'
  }));

  // One-off costs and other income
  c.spend(150, { account: 'Cash', amount: 3600, category: 'Vet Care', time: '09:50', place: CLINIC, payee: CLINIC, description: 'Annual boosters for Kiki, Mochi and Truffle' });
  c.spend(143, { account: 'Cash', amount: 2350, category: 'Vet Care', labels: [emergency], time: '20:10', place: CLINIC, payee: CLINIC, description: 'After-hours visit: Nori, upset stomach' });
  c.spend(180, { account: 'Cash', amount: 950, category: 'Vet Care', cats: [bruno], time: '11:00', place: CLINIC, payee: CLINIC, description: 'Bruno: weight and dental check' });
  c.spend(62, { account: 'GCash', amount: 1250, category: 'Vet Care', time: '17:30', payee: CLINIC, description: 'Deworming tablets for the adults' });
  c.spend(66, { account: 'GCash', amount: 1890, category: 'Other Expense', labels: [nursery], time: '18:20', payee: 'Demo Home Supply', description: 'Heating pad and kitten scale' });
  c.spend(9, { account: 'Cash', amount: 1500, category: 'Vet Care', cats: [mochi], time: '10:40', place: CLINIC, payee: CLINIC, description: 'Mochi: prenatal ultrasound and vitamins' });
  c.spend(32, { account: 'GCash', amount: 1245, category: 'Food - Wet', cats: 'all', time: '16:47', payee: PET_SHOP, description: 'Wet food pouches', voided: 'Entered twice' });
  c.spend(52, { account: 'GCash', amount: 2500, category: 'Other Expense', cats: [bruno], labels: [show], time: '12:00', payee: 'Demo Cat Fanciers Club', description: 'Cat show entry fee for Bruno' });
  c.spend(47, { account: 'Cash', amount: 780, category: 'Grooming Items', cats: [bruno], labels: [show], time: '08:15', payee: PET_SHOP, description: 'Show grooming kit' });
  c.spend(46, { account: 'Cash', amount: 640, category: 'Other Expense', cats: [bruno], labels: [show], time: '07:30', description: 'Transport and parking for the cat show' });
  c.earn(46, { account: 'Cash', amount: 3000, category: 'Other Income', labels: [show], time: '17:00', payee: 'Demo Cat Fanciers Club', description: 'Cat show prize, Best British Shorthair' });
  c.earn(160, { account: 'Bank Transfer', amount: 6000, category: 'Other Income', time: '14:00', payee: 'Demo Partner Cattery', description: 'Stud service, Bruno' });
  c.earn(78, { account: 'GCash', amount: 1200, category: 'Other Income', time: '11:25', description: 'Sold spare carrier and scratching post' });

  // Payments that repeat
  const plan = (values) => c.row('planned_payments', { every: 1, done_count: 0, is_automatic: 0, created_at: c.stamp(299), ...values });
  const powerDates = { frequency: 'Monthly', every: 1, start_date: c.date(290), done_count: 0, end_date: null, end_count: null };
  const powerDue = slotsUntil(powerDates, 0, c.today);
  const power = { account: 'Bank Transfer', amount: 1380, category: 'Other Expense', payee: 'Demo Electric Company', description: 'Kitten room electricity share' };
  const powerId = plan({ name: 'Kitten room electricity', entry: c.savedEntry(power), frequency: 'Monthly', start_date: powerDates.start_date, done_count: powerDue.length, is_automatic: 1 });
  for (const { date } of powerDue) c.spend((Date.parse(c.today) - Date.parse(date)) / 86400000, { ...power, planned: powerId });

  const sand = { account: 'GCash', amount: 1450, category: 'Potty Litter', payee: PET_SHOP, description: 'Unscented tofu litter, 6 bags' };
  const sandId = plan({ name: 'Litter order', entry: c.savedEntry(sand), frequency: 'Weekly', every: 3, start_date: c.date(294), done_count: 14 });
  c.repeat(21, 21, 294, () => ({ ...sand, cats: 'all', time: '09:15', planned: sandId }));
  plan({
    name: 'Anti-rabies for Kiki and Otis', frequency: 'Once', start_date: c.date(-5), created_at: c.stamp(14),
    entry: c.savedEntry({ account: 'Cash', amount: 1300, category: 'Vet Care', payee: CLINIC, place: CLINIC, description: 'Annual anti-rabies shots' })
  });

  // Money between accounts
  for (const [ago, amount] of [[262, 3000], [40, 2000]]) c.move(ago, 'GCash', 'Cash', amount, 'Cash for vet visits');
  for (const ago of [190, 160, 130, 95, 65, 35, 5]) c.move(ago, 'Bank Transfer', 'Savings', 5000, 'Monthly savings');
  for (const ago of [264, 236, 176, 90, 56, 29]) c.move(ago, 'Bank Transfer', 'GCash', 6000, 'Top-up for supplies');
  c.move(115, 'Cash', 'Bank Transfer', 15000, 'Deposited the cash from handovers');

  const debt = (values) => c.row('debts', { created_at: `${values.debt_date}T12:00:00.000Z`, ...values });
  const sister = debt({ direction: 'Borrowed', person: 'Claire Reyes', note: 'Deposit for the kitten room aircon', debt_date: c.date(245), due_date: c.date(185), status: 'Paid' });
  c.move(245, null, 'Bank Transfer', 8000, 'Deposit for the kitten room aircon', { id: sister, effect: 'Increase' });
  c.move(199, 'Bank Transfer', null, 8000, '', { id: sister, effect: 'Repay' });
  c.spend(243, { account: 'Bank Transfer', amount: 11500, category: 'Other Expense', time: '13:40', payee: 'Demo Home Supply', description: 'Aircon unit for the kitten room' });
  const cousin = debt({ direction: 'Lent', person: 'Joana Reyes', note: 'Pet taxi fare and carrier', debt_date: c.date(45), due_date: c.date(-6), status: 'Open' });
  c.move(45, 'GCash', null, 3000, 'Pet taxi fare and carrier', { id: cousin, effect: 'Increase' });
  c.move(19, null, 'GCash', 1000, '', { id: cousin, effect: 'Repay' });

  // Budgets, goals and templates
  const food = ['Food - Wet', 'Food - Dry', 'Food - Treats'];
  const budget = (name, period, amount, extra = {}) => c.row('budgets', { name, period, amount_php: amount, created_at: c.stamp(200), ...extra });
  budget('Cat food', 'Monthly', 6500, { categories: JSON.stringify(food) });
  budget('Vet care', 'Monthly', 6000, { categories: JSON.stringify(['Vet Care']) });
  budget('Litter and cleaning', 'Monthly', 4000, { categories: JSON.stringify(['Potty Litter', 'Cleaning Supplies']) });
  budget('Everything', 'Yearly', 185000);
  budget('Cat show', 'One-Time', 5000, { label_ids: JSON.stringify([show]), start_date: c.date(60), end_date: c.date(40), is_archived: 1 });

  const goal = (name, target, created, savings, extra = {}) => {
    const id = c.row('goals', { name, target_php: target, created_at: c.stamp(created), ...extra });
    savings.forEach(([ago, amount], i) => c.insert('goal_savings', { goal_id: id, amount_php: amount, saved_date: c.date(ago), is_start: i === 0 ? 1 : 0 }));
  };
  goal('Vet emergency fund', 40000, 190, [[190, 5000], [160, 3500], [130, 3500], [95, 4000], [65, 4000], [35, 4000], [5, 4000]], { target_date: c.date(-150) });
  goal('Bigger playpen', 9000, 65, [[65, 1000], [35, 1500], [5, 1500]]);
  goal('Travel carriers', 4500, 200, [[200, 1500], [170, 1500], [140, 1500]], { status: 'Reached' });

  const template = (name, entry) => c.row('templates', { name, entry: c.savedEntry(entry) });
  template('Vet visit', { account: 'Cash', category: 'Vet Care', payee: CLINIC, place: CLINIC });
  template('Wet food refill', { account: 'GCash', amount: 1250, category: 'Food - Wet', payee: PET_SHOP, description: 'Wet food pouches', mode: 'All Cats' });
  template('Buyer starter kit', { account: 'GCash', amount: 650, category: 'Buyer Freebies', payee: PET_SHOP, description: 'Carrier pad, kibble and a toy' });

  c.finish();
}

/** Claire: a smaller Ragdoll home. Hannah never sees these records. */
function seedClaire(db, ownerId) {
  const c = openCattery(db, ownerId);
  c.setAccount('GCash', 14000, 2000);
  c.setAccount('Bank Transfer', 32000);
  c.setAccount('Cash', 6000);

  const snow = parent(c.addCat(adult({
    name: 'Snow', breed_name: 'Ragdoll', color: 'Blue Bicolor', sex: 'Female', born: 1090, pedigree_info: 'Registered dam',
    mother_label: 'Luna (Ragdoll)', father_label: 'Frost (Ragdoll)', personality: 'Relaxed and very social.', medical_notes: 'Claire private note: Clear heart scan.'
  })), 'Ragdoll');
  const atlas = parent(c.addCat(adult({
    name: 'Atlas', breed_name: 'Ragdoll', color: 'Seal Point', sex: 'Male', born: 1240, pedigree_info: 'Registered sire',
    mother_label: 'Hazel (Ragdoll)', father_label: 'Titan (Ragdoll)', personality: 'Big, slow and gentle.', medical_notes: 'Claire private note: Brush twice a week.'
  })), 'Ragdoll');
  c.addGroup('Breeding Cats', 'Snow and Atlas.', 299, [snow, atlas]);

  const papers = 'Clinic Vaccination Card + Pedigree Copy';
  c.raiseLitter({
    born: 278, mother: snow, father: atlas, notes: 'All rehomed.', papers, diet: 'High-protein kitten kibble',
    kittens: [
      { name: 'Cloud', breed_name: 'Ragdoll', color: 'Lilac Bicolor', sex: 'Female', price_php: 27000, personality: 'Dreamy and slow to startle.',
        sale: { ...buyer('Isabel Navarro', 21), reserved: 204, release: 184, fee: 5000, place: 'BGC High Street', done: true } },
      { name: 'Bella', breed_name: 'Ragdoll', color: 'Seal Bicolor', sex: 'Female', price_php: 26500, personality: 'Greets everyone with a chirp.',
        sale: { ...buyer('Luis Fernandez', 22), reserved: 198, release: 180, fee: 5000, plan: 'Installment', installments: [[189, 8000, 'GCash']], place: 'Ayala Triangle', done: true } },
      { name: 'Simba', breed_name: 'Ragdoll', color: 'Flame Point', sex: 'Male', price_php: 25000, personality: 'Playful until exactly 9 PM.',
        sale: { ...buyer('Grace Uy', 23), reserved: 187, release: 172, fee: 5000, place: 'BGC High Street', time: '4:00 PM', done: true } }
    ]
  });
  const kittens = c.raiseLitter({
    born: 98, mother: snow, father: atlas, notes: 'BGC home kittens.', papers, diet: 'High-protein kitten kibble + treats',
    kittens: [
      { name: 'Misty', breed_name: 'Ragdoll', color: 'Blue Bicolor', sex: 'Female', price_php: 27000, shared: true, personality: 'Floppy and gentle; loves quiet rooms.', medical_notes: 'Claire private note: Clear vet check.' },
      { name: 'Casper', breed_name: 'Ragdoll', color: 'Seal Mitted', sex: 'Male', price_php: 25500, personality: 'Sweet-tempered and follows owners around.', medical_notes: 'Claire private note: Clear vet check.' },
      { name: 'Pearl', breed_name: 'Ragdoll', color: 'Lilac Point', sex: 'Female', price_php: 26000, personality: 'Quiet, curious and very soft.', medical_notes: 'Claire private note: Clear vet check.',
        sale: { ...buyer('Miguel Torres', 24), reserved: 15, release: -4, time: '1:00 PM', fee: 5000, plan: 'Installment', installments: [[6, 10000, 'Bank Transfer']], place: 'BGC High Street' } }
    ]
  });
  c.addGroup('Kittens at Home', '', 60, kittens);
  for (const cat of [snow, atlas]) {
    c.health(120, cat, 'Vaccination', 'Annual 4-in-1 Booster', 'Up to date');
    c.health(88, cat, 'Deworming', 'Quarterly Deworming', '', 3);
  }

  const heads = (ago) => c.catsAtHome(ago).length;
  c.repeat(13, 28, 298, (ago) => ({ account: 'Bank Transfer', amount: roundTo(1300 + heads(ago) * 220, 10), category: 'Food - Dry', cats: 'all', time: '18:10', payee: PET_SHOP, description: 'High-protein kibble' }));
  c.repeat(6, 28, 298, (ago) => ({ account: 'GCash', amount: roundTo(500 + heads(ago) * 110, 10), category: 'Food - Wet', cats: 'all', time: '18:15', payee: PET_SHOP, description: 'Wet food trays' }));
  c.repeat(10, 21, 298, (ago) => ({ account: 'GCash', amount: roundTo(480 + heads(ago) * 95, 10), category: 'Potty Litter', cats: 'all', time: '10:30', payee: PET_SHOP, description: 'Clumping litter' }));
  c.repeat(24, 60, 298, () => ({ account: 'Cash', amount: 450, category: 'Cleaning Supplies', time: '09:00', payee: 'Demo Home Supply', description: 'Enzyme cleaner and lint rollers' }));
  c.spend(120, { account: 'Cash', amount: 2400, category: 'Vet Care', time: '10:00', place: CLINIC, payee: CLINIC, description: 'Annual boosters for Snow and Atlas' });
  for (const ago of [176, 60]) c.move(ago, 'Bank Transfer', 'Cash', 4000, 'Cash for vet visits');
  c.move(100, 'Bank Transfer', 'GCash', 6000, 'Top-up for supplies');

  const loan = c.row('debts', { direction: 'Lent', person: 'Hannah Reyes', note: 'Deposit for the kitten room aircon', debt_date: c.date(245), due_date: c.date(185), status: 'Paid', created_at: c.stamp(245) });
  c.move(245, 'Bank Transfer', null, 8000, 'Deposit for the kitten room aircon', { id: loan, effect: 'Increase' });
  c.move(199, null, 'Bank Transfer', 8000, '', { id: loan, effect: 'Repay' });
  c.row('budgets', { name: 'Monthly costs', period: 'Monthly', amount_php: 9000, created_at: c.stamp(150) });
  const scans = c.row('goals', { name: 'Heart scans for the kittens', target_php: 12000, target_date: c.date(-90), created_at: c.stamp(90) });
  [[90, 2000], [60, 2000], [30, 2000]].forEach(([ago, amount], i) => c.insert('goal_savings', { goal_id: scans, amount_php: amount, saved_date: c.date(ago), is_start: i === 0 ? 1 : 0 }));

  c.finish();
}

/** Fills a new database with a cattery that has been running for about ten months. */
export function seedDemo(db) {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  withTransaction(db, () => {
    const started = `${addDaysIso(defaultToday(db), -300)}T08:00:00.000Z`;
    const { hannahId, claireId, visitorId } = seedAccounts(db, started);
    seedHannah(db, hannahId);
    seedClaire(db, claireId);

    const insert = inserter(db);
    for (const cat of db.prepare('SELECT name, share_token, shared_at FROM cats WHERE share_enabled = 1 ORDER BY id').all()) {
      if (cat.name === 'Pudding') continue;
      insert('saved_cards', { user_id: visitorId, share_token: cat.share_token, cat_name: cat.name, saved_at: cat.shared_at });
    }
  });
  finishSeed(db);
}
