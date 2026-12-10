// Decide which Contact Form page a submission belongs to.
// Order: category sent by the form > page URL > "Contact".

const ALIASES = {
  industries: 'Industries',
  industry: 'Industries',
  solutions: 'Solutions',
  solution: 'Solutions',
  casestudy: 'Case Study',
  casestudies: 'Case Study',
  blog: 'Blog',
  blogs: 'Blog',
  service: 'Service',
  services: 'Service',
  career: 'Career',
  careers: 'Career',
  client: 'Client',
  clients: 'Client',
  footer: 'Footer',
  contact: 'Contact',
  contactus: 'Contact',
  other: 'Other'
};

// "Case-Study", "case_study", "Footer Contact Form" -> alias key
const toKey = (value) => {
  const key = String(value || '').toLowerCase().replace(/[^a-z]/g, '').replace(/form$/, '');
  return key.replace(/(.+)contact$/, '$1');
};

const fromPageUrl = (pageUrl) => {
  let path;
  try {
    path = new URL(pageUrl).pathname;
  } catch {
    return null;
  }
  // First path segment that names a form wins: /services/ai -> Service
  for (const segment of path.split('/')) {
    const match = ALIASES[toKey(segment)];
    if (match) return match;
  }
  return null;
};

exports.resolveContactCategory = (category, pageUrl) => {
  if (category) return ALIASES[toKey(category)] || 'Other';
  return fromPageUrl(pageUrl) || 'Contact';
};
