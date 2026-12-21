const mongoose = require('mongoose');
const Company = require('../models/companyModel');
const Website = require('../models/websiteModel');
const User = require('../models/userModel');

/**
 * Generates a base MongoDB filter object based on the user's role hierarchy.
 * 
 * - Superadmin / Super roles: Sees all data (returns empty filter).
 * - Admin / Company Admin / Editor / Viewer: Sees data for their company (and restricted websites if configured).
 */
exports.getHierarchyFilter = (req, res) => {
  const filter = {};

  if (!req.user) {
    return { success: false, statusCode: 401, message: 'Unauthorized' };
  }

  if (req.user.role === 'company_sales') {
    return { success: false, statusCode: 403, message: 'Access denied for Sales role.' };
  }

  if (['superadmin', 'super_user', 'super_editor', 'super_viewer'].includes(req.user.role)) {
    return { success: true, filter };
  }

  if (!req.user.companyId) {
    return { success: false, statusCode: 400, message: 'Company account setup required.' };
  }

  filter.companyId = req.user.companyId;

  if (['company_admin', 'company_editor', 'company_viewer', 'admin', 'viewer'].includes(req.user.role)) {
    if (req.user.accessibleWebsites && req.user.accessibleWebsites.length > 0) {
      filter.websiteId = { $in: req.user.accessibleWebsites };
    }
    return { success: true, filter };
  }

  if (req.user.accessibleWebsites && req.user.accessibleWebsites.length > 0) {
    filter.websiteId = { $in: req.user.accessibleWebsites };
    return { success: true, filter };
  } else {
    filter.websiteId = null;
    return { success: true, filter };
  }
};

/**
 * Helper to escape regex special characters
 */
function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPatternClauses(patterns) {
  return [
    ...patterns.map(p => ({ pageUrl: p })),
    ...patterns.map(p => ({ pageTitle: p })),
    ...patterns.map(p => ({ websiteSlug: p })),
    ...patterns.map(p => ({ project: p })),
  ];
}

/**
 * Resolves both role-based hierarchy filters and URL query parameters (company, website, project).
 * Also gracefully matches legacy unassigned documents whose pageUrl/pageTitle/project/websiteSlug belongs to the resolved company/website.
 */
exports.resolveHierarchyAndScopeFilter = async (req, res) => {
  const hierarchyResult = exports.getHierarchyFilter(req, res);
  if (!hierarchyResult.success) {
    if (res && typeof res.status === 'function') {
      res.status(hierarchyResult.statusCode || 401).json({ success: false, message: hierarchyResult.message });
    }
    return hierarchyResult;
  }

  const filter = { ...hierarchyResult.filter };
  const { company, project, website } = req.query;

  const isSuper = req.user && ['superadmin', 'super_user', 'super_editor', 'super_viewer'].includes(req.user.role);

  // Check DB user's accessibleWebsites if non-super role
  let allowedWebsiteIds = null;
  if (!isSuper && req.user.id) {
    const dbUser = await User.findById(req.user.id).select('accessibleWebsites').lean();
    if (dbUser && Array.isArray(dbUser.accessibleWebsites) && dbUser.accessibleWebsites.length > 0) {
      allowedWebsiteIds = dbUser.accessibleWebsites.map(id => String(id));
      filter.websiteId = { $in: dbUser.accessibleWebsites };
    }
  }

  const targetCompany = isSuper ? (company || project) : company;

  let resolvedComp = null;
  if (isSuper && targetCompany && targetCompany !== 'all') {
    resolvedComp = await Company.findOne({
      $or: [
        { slug: targetCompany.toLowerCase().trim() },
        { name: new RegExp(`^${escapeRegex(targetCompany.trim())}$`, 'i') },
        ...(mongoose.Types.ObjectId.isValid(targetCompany) ? [{ _id: targetCompany }] : [])
      ]
    }).lean();

    if (resolvedComp) {
      filter.companyId = resolvedComp._id;
    } else {
      filter.companyId = new mongoose.Types.ObjectId();
      return { success: true, filter };
    }
  } else if (filter.companyId) {
    resolvedComp = await Company.findById(filter.companyId).lean();
    // If a non-super user explicitly requests a different company, deny cross-tenant data
    if (!isSuper && company && company !== 'all' && resolvedComp) {
      const matchesOwnCompany =
        resolvedComp.slug === company.toLowerCase().trim() ||
        resolvedComp.name.toLowerCase() === company.toLowerCase().trim() ||
        String(resolvedComp._id) === String(company);
      if (!matchesOwnCompany) {
        filter.companyId = new mongoose.Types.ObjectId();
        return { success: true, filter };
      }
    }
  }

  // Determine target website from query
  const targetWebsite = website || (targetCompany && targetCompany !== 'all' ? undefined : project);
  let resolvedWeb = null;

  if (targetWebsite && targetWebsite !== 'all') {
    const cleanTargetWeb = String(targetWebsite).trim();
    const companyScope = resolvedComp ? { companyId: resolvedComp._id } : {};

    resolvedWeb = await Website.findOne({
      ...companyScope,
      $or: [
        { slug: cleanTargetWeb.toLowerCase() },
        { name: new RegExp(`^${escapeRegex(cleanTargetWeb)}$`, 'i') },
        { title: new RegExp(`^${escapeRegex(cleanTargetWeb)}$`, 'i') },
        ...(mongoose.Types.ObjectId.isValid(cleanTargetWeb) ? [{ _id: cleanTargetWeb }] : [])
      ]
    }).lean();

    // Fallback prefix/URL match (e.g. ?project=hutech matching slug "hutech-solutions" or url "hutechsolutions.ai")
    if (!resolvedWeb) {
      resolvedWeb = await Website.findOne({
        ...companyScope,
        $or: [
          { slug: new RegExp(`^${escapeRegex(cleanTargetWeb)}`, 'i') },
          { url: new RegExp(escapeRegex(cleanTargetWeb), 'i') }
        ]
      }).lean();
    }

    if (resolvedWeb) {
      // Enforce accessibleWebsites restriction if configured on the user
      if (allowedWebsiteIds && !allowedWebsiteIds.includes(String(resolvedWeb._id))) {
        filter.websiteId = new mongoose.Types.ObjectId();
        return { success: true, filter };
      }
      if (!resolvedComp && resolvedWeb.companyId) {
        resolvedComp = await Company.findById(resolvedWeb.companyId).lean();
      }
      filter.websiteId = resolvedWeb._id;
    } else {
      filter.websiteId = new mongoose.Types.ObjectId();
      return { success: true, filter };
    }
  }

  // Build query with graceful fallback for legacy/unlinked records while preserving tenant isolation
  if (resolvedWeb) {
    const targetCompId = resolvedComp ? resolvedComp._id : resolvedWeb.companyId;
    const rawUrl = (resolvedWeb.url || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].trim();
    const webSlug = resolvedWeb.slug || '';
    const webName = resolvedWeb.name || '';
    const webTitle = resolvedWeb.title || '';

    const patterns = [];
    if (rawUrl) patterns.push(new RegExp(escapeRegex(rawUrl), 'i'));
    if (webSlug && webSlug.length >= 3 && !['all', 'com', 'org', 'net'].includes(webSlug)) {
      patterns.push(new RegExp(escapeRegex(webSlug), 'i'));
      // Also match short root token before first hyphen (e.g., "hutech" from "hutech-solutions")
      const shortToken = webSlug.split('-')[0];
      if (shortToken && shortToken.length >= 4 && !['main', 'site', 'test', 'demo'].includes(shortToken)) {
        patterns.push(new RegExp(`^${escapeRegex(shortToken)}$`, 'i'));
      }
    }
    if (webName && webName.length >= 3) patterns.push(new RegExp(escapeRegex(webName), 'i'));
    if (webTitle && webTitle.length >= 3 && webTitle !== webName) patterns.push(new RegExp(escapeRegex(webTitle), 'i'));

    const siblingWebsiteCount = targetCompId
      ? await Website.countDocuments({ companyId: targetCompId })
      : 0;

    const legacyBranches = [];
    if (patterns.length > 0) {
      legacyBranches.push({
        websiteId: { $in: [null, undefined] },
        ...(targetCompId ? { companyId: { $in: [targetCompId, null, undefined] } } : {}),
        $or: buildPatternClauses(patterns)
      });
    }
    if (targetCompId && siblingWebsiteCount <= 1) {
      legacyBranches.push({
        companyId: targetCompId,
        websiteId: { $in: [null, undefined] }
      });
    }

    if (legacyBranches.length > 0) {
      filter.$or = [
        { websiteId: resolvedWeb._id },
        ...legacyBranches
      ];
      delete filter.websiteId;
      delete filter.companyId;
    }
  } else if (resolvedComp) {
    const compWebsites = await Website.find({ companyId: resolvedComp._id }).lean();
    const webIds = allowedWebsiteIds
      ? compWebsites.filter(w => allowedWebsiteIds.includes(String(w._id))).map(w => w._id)
      : compWebsites.map(w => w._id);

    if (allowedWebsiteIds) {
      // Restricted user with explicit websites: only match their allowed websites under this company
      filter.$or = [
        { companyId: resolvedComp._id, websiteId: { $in: webIds } },
        ...(webIds.length > 0 ? [{ websiteId: { $in: webIds } }] : [])
      ];
      delete filter.companyId;
      delete filter.websiteId;
    } else {
      const domainPatterns = [];
      compWebsites.forEach(w => {
        if (w.url) {
          const dom = w.url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].trim();
          if (dom) domainPatterns.push(new RegExp(escapeRegex(dom), 'i'));
        }
        if (w.slug && w.slug.length >= 3) {
          domainPatterns.push(new RegExp(escapeRegex(w.slug), 'i'));
        }
      });

      if (resolvedComp.slug && resolvedComp.slug.length >= 3) {
        domainPatterns.push(new RegExp(escapeRegex(resolvedComp.slug), 'i'));
      }
      if (resolvedComp.name && resolvedComp.name.length >= 3) {
        domainPatterns.push(new RegExp(escapeRegex(resolvedComp.name), 'i'));
      }

      filter.$or = [
        { companyId: resolvedComp._id },
        ...(webIds.length > 0 ? [{ websiteId: { $in: webIds } }] : []),
        ...(domainPatterns.length > 0 ? [{
          companyId: { $in: [null, undefined] },
          $or: buildPatternClauses(domainPatterns)
        }] : [])
      ];
      delete filter.companyId;
    }
  }

  return { success: true, filter, company: resolvedComp, website: resolvedWeb };
};
