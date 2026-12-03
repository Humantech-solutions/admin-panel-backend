// Job descriptions come from RecruitPro, so both systems compare against the same text.
// Openings that RecruitPro doesn't have fall back to the saved website copy.
const SAVED_JOBS = require('../data/jobDescriptions');

const CACHE_MS = 5 * 60 * 1000;
const MIN_SKILLS = 3;
const HUTECH_COMPANY_ID = 'eb655550-e813-4c9c-96ba-852388101be8';

// [label, aliases looked for in the job text and resume, extra case-sensitive job-text pattern]
// Specific names come before the shorter ones they contain.
const SKILLS = [
  ['Test planning & test cases', ['test plan', 'test plans', 'test case', 'test cases']],
  ['Jira', ['jira']],
  ['Bugzilla', ['bugzilla']],
  ['SDLC', ['sdlc', 'stlc', 'software development life cycle']],
  ['Agile', ['agile', 'scrum']],
  ['API testing', ['api testing']],
  ['Postman', ['postman']],
  ['RestAssured', ['restassured', 'rest assured']],
  ['Database validation', ['database validation']],
  ['Web & mobile testing', ['web and mobile application testing', 'web testing', 'mobile testing', 'manual testing', 'functional testing', 'regression testing']],
  ['Selenium', ['selenium']],
  ['Cypress', ['cypress', 'playwright']],
  ['JMeter', ['jmeter']],
  ['GitHub Actions', ['github actions']],
  ['GitLab CI', ['gitlab ci']],
  ['Jenkins', ['jenkins']],
  ['CI/CD', ['ci/cd', 'continuous integration']],
  ['AWS', ['aws', 'amazon web services']],
  ['Azure', ['azure']],
  ['GCP', ['gcp', 'google cloud platform', 'google cloud']],
  ['CloudWatch', ['cloudwatch']],
  ['Docker', ['docker']],
  ['Kubernetes', ['kubernetes', 'k8s']],
  ['Terraform', ['terraform']],
  ['Ansible', ['ansible']],
  ['Linux', ['linux', 'ubuntu', 'centos']],
  ['Windows Server', ['windows server']],
  ['Bash / Shell', ['bash', 'shell script', 'shell scripting']],
  ['PowerShell', ['powershell']],
  ['Prometheus', ['prometheus']],
  ['Grafana', ['grafana']],
  ['Node.js', ['node.js', 'nodejs', 'node js']],
  ['Python', ['python']],
  ['JavaScript', ['javascript']],
  ['TypeScript', ['typescript']],
  ['Java', ['java', 'core java']],
  ['Go', ['golang'], /\bGo\b/],
  ['Express', ['express.js', 'expressjs', 'express']],
  ['Django', ['django']],
  ['FastAPI', ['fastapi']],
  ['Spring Boot', ['spring boot', 'springboot']],
  ['Hibernate', ['hibernate']],
  ['REST APIs', ['restful apis', 'restful', 'rest apis', 'rest api', 'web services']],
  ['Microservices', ['microservices', 'microservice']],
  ['GraphQL', ['graphql']],
  ['PostgreSQL', ['postgresql', 'postgres']],
  ['MySQL', ['mysql']],
  ['SQL Server', ['sql server']],
  ['Oracle', ['oracle']],
  ['MongoDB', ['mongodb', 'mongo db']],
  ['Cassandra', ['cassandra']],
  ['Redis', ['redis']],
  ['RabbitMQ', ['rabbitmq']],
  ['Kafka', ['kafka']],
  ['SQL', ['sql']],
  ['Git', ['git', 'github', 'gitlab']],
  ['JWT', ['jwt']],
  ['OAuth', ['oauth']],
  ['Maven', ['maven']],
  ['Gradle', ['gradle']],
  ['JUnit', ['junit']],
  ['Mockito', ['mockito']],
  ['Unit testing', ['unit testing', 'unit tests', 'unit test']],
  ['React', ['react.js', 'reactjs', 'react']],
  ['Angular', ['angular']],
  ['Vue.js', ['vue.js', 'vuejs', 'vue']],
  ['Shopify', ['shopify', 'liquid']],
];

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termPattern = (term) => new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}(?![a-z0-9])`, 'gi');

function skillsInLine(line) {
  let rest = line;
  const found = [];
  for (const [label, aliases, extra] of SKILLS) {
    let hit = Boolean(extra && extra.test(rest));
    if (hit) rest = rest.replace(extra, ' ');
    for (const alias of aliases) {
      const next = rest.replace(termPattern(alias), '$1 ');
      if (next !== rest) hit = true;
      rest = next;
    }
    if (hit) found.push({ label, aliases });
  }
  return found;
}

// A line offering a choice ("A or B", "such as", "A/B") counts as one skill; otherwise each counts.
function toSkillGroups(lines) {
  const groups = new Map();
  for (const line of lines) {
    const found = skillsInLine(line);
    if (!found.length) continue;
    const isChoice = /\bor\b|such as|including|[a-z]\/[a-z]/i.test(line.replace(/ci\/cd/gi, ''));
    for (const group of isChoice ? [found] : found.map((f) => [f])) {
      const label = group.map((f) => f.label).join(' / ');
      groups.set(label, [label, ...group.flatMap((f) => f.aliases)]);
    }
  }
  return [...groups.values()];
}

function splitSections(text) {
  const sections = {};
  let current = 'intro';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const isBullet = /^[-*•▪◦]|^\d+[.)]/.test(line);
    if (!isBullet && line.length < 50 && !/[.:;,]$/.test(line.replace(/:$/, ''))) {
      current = line.toLowerCase().replace(/:$/, '');
      continue;
    }
    (sections[current] ||= []).push(line.replace(/^[-*•▪◦\d.)\s]+/, ''));
  }
  return sections;
}

// Turns a RecruitPro job into the shape the analysis uses, or null if no skills can be read from it.
function fromRecruitPro(job, savedJob) {
  const sections = splitSections(job.requirements);
  const pick = (pattern) => Object.entries(sections).filter(([name]) => pattern.test(name)).flatMap(([, lines]) => lines);

  let requiredLines = pick(/required|must.have|technical skills|key skills/);
  const preferredLines = pick(/preferred|good.to.have|nice.to.have/);
  if (!requiredLines.length) {
    requiredLines = String(`${job.requirements || ''}\n${job.superpowers || ''}`).split(/\r?\n/);
  }

  const required = toSkillGroups(requiredLines);
  if (required.length < MIN_SKILLS) return null;
  const requiredLabels = new Set(required.map(([label]) => label));

  const years = String(job.experience || '').match(/\d+(\.\d+)?/g)?.map(Number) || [];
  const degreeLine = pick(/education|qualification/).find((l) => /bachelor|master|degree|diploma/i.test(l));
  const duties = Object.entries(splitSections(job.description))
    .filter(([name]) => /responsibilit/.test(name))
    .flatMap(([, lines]) => lines);

  return {
    slug: job.slug,
    title: job.title,
    url: savedJob?.url || `https://recruitpro.hutechsolutions.in/careers/${job.slug}`,
    source: 'recruitpro',
    titlePatterns: savedJob?.titlePatterns || [new RegExp(escapeRegex(job.title), 'i')],
    minExperience: years.length ? years[0] : null,
    maxExperience: years.length ? years[1] ?? years[0] : null,
    education: degreeLine || null,
    required,
    preferred: toSkillGroups(preferredLines).filter(([label]) => !requiredLabels.has(label)),
    responsibilities: duties.slice(0, 8),
    requirementsText: String(job.requirements || '').slice(0, 6000),
  };
}

// RecruitPro openings win; saved website openings fill the gaps.
function mergeJobs(recruitProJobs) {
  const saved = SAVED_JOBS.map((j) => ({ ...j, source: 'website' }));
  const bySlug = new Map(saved.map((j) => [j.slug, j]));
  for (const job of recruitProJobs) {
    const converted = fromRecruitPro(job, bySlug.get(job.slug));
    if (converted) bySlug.set(converted.slug, converted);
  }
  return [...bySlug.values()];
}

let cache = { at: 0, jobs: null };

async function getJobs() {
  if (cache.jobs && Date.now() - cache.at < CACHE_MS) return cache.jobs;
  const base = (process.env.RECRUITPRO_API_URL || 'https://apis.recruitpro.hutechsolutions.in/api').replace(/\/+$/, '');
  const companyId = process.env.RECRUITPRO_COMPANY_ID || HUTECH_COMPANY_ID;
  try {
    const response = await fetch(`${base}/jobs/public`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const data = await response.json();
    // The endpoint lists every company, so keep only this company's open jobs.
    const open = (data.jobs || []).filter((j) => j.companyId === companyId && j.enabled !== false);
    cache = { at: Date.now(), jobs: mergeJobs(open) };
    return cache.jobs;
  } catch (error) {
    console.warn('RecruitPro jobs unavailable, using saved job descriptions:', error.message);
    return cache.jobs || mergeJobs([]);
  }
}

module.exports = { getJobs, mergeJobs, fromRecruitPro };
