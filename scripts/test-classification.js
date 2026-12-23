// Classification and routing tests. Needs no database, mail server or API key:
//   node --test scripts/test-classification.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

delete process.env.GEMINI_API_KEY;
const src = (p) => path.join(__dirname, '../src', p);

// ---------- Fakes ----------
const sent = [];
const fake = (file, exports) => {
  const id = require.resolve(src(file));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
fake('utils/emailUtil', { sendEmail: async (m) => { sent.push(m); return { success: true }; } });
fake('utils/resolverUtil', {
  resolveCompanyAndWebsite: async () => ({ companyId: '0000000000000000000000c1', companyName: 'Hutech', projectSlug: 'hutech' }),
});
let scope = {};
fake('utils/permissionUtil', { resolveHierarchyAndScopeFilter: async () => ({ success: true, filter: { ...scope } }) });

const matches = (doc, query) => Object.entries(query).every(([key, want]) => {
  if (key === '$and') return want.every((q) => matches(doc, q));
  if (key === '$or') return want.some((q) => matches(doc, q));
  const have = key.split('.').reduce((o, k) => o?.[k], doc);
  if (want instanceof RegExp) return want.test(have || '');
  if (want === null) return have == null;
  if (typeof want === 'object' && '$ne' in want) return have !== want.$ne;
  if (typeof want === 'object' && '$exists' in want) return (have !== undefined) === want.$exists;
  return String(have) === String(want);
});
const chain = (value) => ({
  populate() { return this; }, sort() { return this; }, select() { return this; }, limit() { return this; },
  lean: async () => value,
  then: (ok, fail) => Promise.resolve(value).then(ok, fail),
});
const apply = (doc, update) => {
  for (const [key, value] of Object.entries(update.$set || update)) {
    const parts = key.split('.');
    const last = parts.pop();
    parts.reduce((o, k) => (o[k] ||= {}), doc)[last] = value;
  }
};
function inMemory(Model) {
  const rows = [];
  Model.prototype.save = async function () {
    await this.validate();
    rows.push(this.toObject());
  };
  Model.find = (q = {}) => chain(rows.filter((r) => matches(r, q)));
  Model.findOne = (q) => chain(rows.find((r) => matches(r, q)) || null);
  Model.updateOne = async (q, u) => { const r = rows.find((x) => matches(x, q)); if (r) apply(r, u); };
  Model.findByIdAndUpdate = (id, u) => {
    const r = rows.find((x) => String(x._id) === String(id));
    if (r) apply(r, u);
    return chain(r || null);
  };
  return rows;
}

const Contact = require(src('models/contactModel'));
const Career = require(src('models/careerModel'));
const SalesLead = require(src('models/salesLeadModel'));
const contacts = inMemory(Contact);
const applications = inMemory(Career);
let salesQuery;
SalesLead.find = (q) => { salesQuery = q; return chain([]); };

const contactController = require(src('controllers/contactController'));
const careerController = require(src('controllers/careerController'));
const { classify, route, classifyRecord } = require(src('services/enquiryClassifier'));

const call = async (handler, req) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ query: {}, params: {}, body: {}, headers: {}, user: { id: '0000000000000000000000a1', role: 'superadmin' }, ...req }, res);
  return res;
};
const settle = () => new Promise((r) => setTimeout(r, 20));
const submit = async (category, subject, message) => {
  const res = await call(contactController.submitContact, {
    body: { name: 'Test', email: 'test@example.com', category, subject, message, pageUrl: 'https://example.com/x', pageTitle: 'X' },
  });
  assert.equal(res.code, 200);
  await settle();
  return contacts.at(-1);
};

// ---------- Every form: [form sent by website, subject, message, expected tab] ----------
const CASES = [
  ['', 'Job', 'I am looking for a Java Developer job', 'Career'],
  ['Footer', 'Hello', 'We want a business partnership and collaboration with you', 'Other'],
  ['Career', 'Question', 'Can you tell me about your services?', 'Service'],
  ['Client', 'Hi', 'Are you currently hiring? I want to apply for an opening', 'Career'],
  ['Contact', 'Info', 'We want to know about your solutions, ERP and HRMS', 'Solutions'],
  ['Blog', 'Proposal', 'I have a business proposal for a partnership', 'Other'],
  ['Industries', 'Help', 'We need your services for cloud migration', 'Service'],
  ['Solutions', 'Opening', 'Is there any job opening for me? My resume is ready', 'Career'],
  ['Service', 'Case study', 'Please share the case study on your banking work', 'Case Study'],
  ['Case Study', 'Blog', 'Your blog post on agentic AI was useful', 'Blog'],
  ['Blog', 'Project', 'We are your client and our ongoing project has an invoice issue', 'Client'],
  ['Contact', 'Domain', 'Do you have experience in the healthcare industry?', 'Industries'],
  ['Client', 'General question', 'Where are you located? Office address please', 'Contact'],
  ['Footer', 'General question', 'Where are you located? Office address please', 'Footer'],
];

for (const [form, subject, message, expected] of CASES) {
  test(`${form || 'Contact (page URL)'} form -> ${expected}: ${message}`, async () => {
    const before = contacts.length;
    const row = await submit(form, subject, message);
    assert.equal(contacts.length, before + 1, 'exactly one record');
    assert.equal(row.category, expected);
    assert.equal(row.originalCategory, form || 'Contact');
    assert.equal(row.message, message);
    assert.equal(row.ai.status, 'done');
  });
}

test('score bands: 80+ routes, 50-79 routes and flags, under 50 stays in All Inquiries', () => {
  const at = (confidence) => route({ intent: 'Service Enquiry', confidence }, 'Contact');
  assert.deepEqual([at(80).category, at(80).reviewRequired], ['Service', false]);
  assert.deepEqual([at(79).category, at(79).reviewRequired], ['Service', true]);
  assert.deepEqual([at(50).category, at(50).reviewRequired], ['Service', true]);
  assert.deepEqual([at(49).category, at(49).reviewRequired], ['Other', true]);
});

test('unclear message is flagged and kept in All Inquiries', async () => {
  const row = await submit('Blog', 'hi', 'hello');
  assert.equal(row.category, 'Other');
  assert.equal(row.reviewStatus, 'Pending');
});

test('submission is saved even when classification fails', async () => {
  const original = Contact.findOne;
  Contact.findOne = () => ({ lean: async () => { throw new Error('boom'); } });
  const row = await submit('Footer', 'Job', 'I am looking for a job');
  Contact.findOne = original;
  assert.equal(row.category, 'Footer');
  assert.equal(row.ai.status, 'failed');
  assert.equal(row.reviewRequired, true);
});

test('a bad Gemini reply falls back to the rules', async () => {
  const realFetch = global.fetch;
  process.env.GEMINI_API_KEY = 'test';
  global.fetch = async () => ({ ok: false, status: 500 });
  const result = await classify({ message: 'I am looking for a job' });
  global.fetch = realFetch;
  delete process.env.GEMINI_API_KEY;
  assert.equal(result.engine, 'rules');
});

test('career application: saved once, classified as Career from the resume', async () => {
  const res = await call(careerController.submitApplication, {
    body: { name: 'Test', email: 'test@example.com', pageTitle: 'Careers', pageUrl: 'https://example.com/careers' },
    file: { filename: 'missing.pdf' },
  });
  await settle();
  assert.equal(res.code, 200);
  assert.equal(applications.length, 1);
  assert.equal(applications[0].category, 'Career');
  assert.equal(applications[0].ai.confidence, 90);
});

test('proposal sent through the application form shows outside Career, without a copy', async () => {
  await call(careerController.submitApplication, {
    body: {
      name: 'Vendor', email: 'v@example.com', pageTitle: 'Careers', pageUrl: 'https://example.com/careers',
      message: 'We are a reseller and want a partnership',
    },
    file: { filename: 'missing.pdf' },
  });
  await settle();
  assert.equal(applications.at(-1).category, 'Other');
  assert.equal(applications.at(-1).reviewRequired, true);
  assert.equal(contacts.filter((c) => c.email === 'v@example.com').length, 0);
});

test('All Inquiries lists every contact and application; Career tab keeps both kinds', async () => {
  const all = (await call(contactController.getAllContacts, {})).body.contacts;
  assert.equal(all.length, contacts.length + applications.length);
  const career = (await call(contactController.getAllContacts, { query: { category: 'Career' } })).body.contacts;
  assert.ok(career.some((r) => r.isCareerApplication));
  assert.ok(career.some((r) => !r.isCareerApplication));
  assert.ok(career.every((r) => r.category === 'Career'));
});

test('admin correction changes the tab, keeps the original, and beats a late AI result', async () => {
  const row = await submit('Contact', 'Job', 'I am looking for a job');
  const res = await call(contactController.updateClassification, { params: { id: row._id }, body: { category: 'Service' } });
  assert.equal(res.code, 200);
  assert.deepEqual([row.category, row.originalCategory, row.reviewStatus], ['Service', 'Contact', 'Reviewed']);
  row.ai.status = 'pending';
  await classifyRecord(Contact, row._id);
  assert.equal(row.category, 'Service');
});

test('admin correction rejects unknown categories and records outside the company', async () => {
  const id = contacts[0]._id;
  assert.equal((await call(contactController.updateClassification, { params: { id }, body: { category: 'Nope' } })).code, 400);
  scope = { companyId: '0000000000000000000000c2' };
  assert.equal((await call(contactController.updateClassification, { params: { id }, body: { category: 'Blog' } })).code, 404);
  assert.equal((await call(contactController.updateStatus, { params: { id }, body: { status: 'Closed' } })).code, 404);
  scope = {};
});

test('company users only ever get their own sales leads', async () => {
  await call(contactController.getAllContacts, { user: { id: 'u', role: 'company_admin', companyId: '0000000000000000000000c2' } });
  assert.equal(salesQuery.companyId, '0000000000000000000000c2');
});
