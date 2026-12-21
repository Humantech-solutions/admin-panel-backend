const mongoose = require('mongoose');
const SalesLead = require('../models/salesLeadModel');
const SalesLeadActivity = require('../models/salesLeadActivityModel');
const DuplicateLeadRequest = require('../models/duplicateLeadRequestModel');
const User = require('../models/userModel');
const Company = require('../models/companyModel');

const LEAD_STATUSES = SalesLead.LEAD_STATUSES;
const LEAD_SOURCES = SalesLead.LEAD_SOURCES;
const LEAD_PRIORITIES = SalesLead.LEAD_PRIORITIES;
const TERMINAL_STATUSES = SalesLead.TERMINAL_STATUSES;
const OPEN_STATUSES = SalesLead.OPEN_STATUSES;
const normalizeStatus = SalesLead.normalizeLeadStatus;

const isTerminalStatus = (status) => TERMINAL_STATUSES.includes(normalizeStatus(status));

// Returns an error message when the status move is not allowed, otherwise null.
// Converted / Not Converted are terminal: only the dedicated Admin "reopen" action can leave them.
function getTransitionError(currentStatus, nextStatus, lead = null) {
  if (lead && lead.duplicateStatus === 'pending') {
    return 'This duplicate lead is awaiting Admin approval and cannot be moved yet.';
  }
  if (lead && lead.duplicateStatus === 'rejected') {
    return 'This duplicate lead was rejected by Admin and cannot be moved.';
  }
  if (lead && lead.duplicateStatus === 'superseded') {
    return 'This lead is inactive because an approved duplicate replaced it.';
  }
  if (!LEAD_STATUSES.includes(nextStatus)) {
    return `Invalid lead status. Allowed: ${LEAD_STATUSES.join(', ')}.`;
  }
  const current = normalizeStatus(currentStatus);
  if (current === nextStatus) {
    return `Lead is already ${nextStatus}.`;
  }
  if (isTerminalStatus(current)) {
    return `This lead is closed (${current}) and cannot be moved. Ask an Admin to reopen it.`;
  }
  return null;
}

// Mutates the lead document with the side-effects of entering `nextStatus`.
function applyStatusToLead(lead, nextStatus) {
  const now = new Date();
  lead.status = nextStatus;
  if (nextStatus !== 'New' && !lead.lastContactedAt) {
    lead.lastContactedAt = now;
  }
  lead.convertedAt = nextStatus === 'Converted' ? now : null;
  lead.closedAt = TERMINAL_STATUSES.includes(nextStatus) ? now : null;
}

// Validates an incoming ?status= filter. Legacy labels are mapped to the new ones.
function parseStatusFilter(raw) {
  if (!raw || raw === 'all') return { value: null };
  const value = normalizeStatus(String(raw));
  if (!LEAD_STATUSES.includes(value)) {
    return { error: `Invalid status filter. Allowed: ${LEAD_STATUSES.join(', ')}.` };
  }
  return { value };
}

const isSuperAdminRole = (role) => ['superadmin', 'super_user'].includes(role);
const isAdminRole = (role) => ['superadmin', 'super_user', 'company_admin'].includes(role);

function normalizePhone(phone) {
  if (!phone) return '';
  return String(phone).replace(/\D/g, '');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function resolveCompanyId(req, explicitCompany) {
  if (req.user.role === 'company_sales' || req.user.role === 'company_admin') {
    return req.user.companyId ? new mongoose.Types.ObjectId(req.user.companyId) : null;
  }

  if (isSuperAdminRole(req.user.role)) {
    const candidate = explicitCompany || req.query.companyId || req.query.company || req.body?.companyId;
    if (!candidate || candidate === 'all') return null;
    if (mongoose.Types.ObjectId.isValid(candidate)) {
      return new mongoose.Types.ObjectId(candidate);
    }
    const comp = await Company.findOne({ slug: String(candidate).toLowerCase().trim() }).select('_id').lean();
    return comp ? comp._id : new mongoose.Types.ObjectId();
  }

  return req.user.companyId ? new mongoose.Types.ObjectId(req.user.companyId) : null;
}

// Pending / rejected duplicates must not count as "existing" leads or as real pipeline leads.
const HIDDEN_DUPLICATE_STATES = ['pending', 'rejected', 'superseded'];
const REAL_LEADS_ONLY = { duplicateStatus: { $nin: HIDDEN_DUPLICATE_STATES } };

async function findDuplicateLead({ companyId, email, phone, leadName, companyName, excludeLeadId = null }) {
  const clauses = [];
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  const digits = normalizePhone(phone);

  if (cleanEmail) {
    clauses.push({ email: cleanEmail });
  }
  if (digits && digits.length >= 7) {
    clauses.push({ normalizedPhone: digits });
  }

  // Same lead name + same company name is also treated as a duplicate.
  const cleanLead = leadName ? String(leadName).trim() : '';
  const cleanCompany = companyName ? String(companyName).trim() : '';
  if (cleanLead && cleanCompany) {
    clauses.push({
      leadName: new RegExp(`^${escapeRegex(cleanLead)}$`, 'i'),
      companyName: new RegExp(`^${escapeRegex(cleanCompany)}$`, 'i'),
    });
  }

  if (clauses.length === 0) return null;

  const query = {
    companyId,
    isArchived: false,
    ...REAL_LEADS_ONLY,
    $or: clauses,
  };
  if (excludeLeadId && mongoose.Types.ObjectId.isValid(excludeLeadId)) {
    query._id = { $ne: new mongoose.Types.ObjectId(excludeLeadId) };
  }

  return SalesLead.findOne(query)
    .populate('assignedTo', 'name email role')
    .populate('createdBy', 'name email role')
    .lean();
}

function formatDuplicatePreview(lead, reqUser) {
  if (!lead) return null;
  const ownerId = lead.assignedTo?._id ? String(lead.assignedTo._id) : String(lead.assignedTo);
  const isOwnLead = ownerId === String(reqUser.id);
  const callerIsAdmin = isAdminRole(reqUser.role);

  const basic = {
    _id: lead._id,
    leadName: lead.leadName,
    companyName: lead.companyName,
    contactPersonName: lead.contactPersonName,
    email: lead.email,
    phone: lead.phone,
    status: lead.status,
    createdAt: lead.createdAt,
    isOwnLead,
  };

  if (callerIsAdmin || isOwnLead) {
    return {
      ...basic,
      location: lead.location,
      serviceInterestedIn: lead.serviceInterestedIn,
      assignedTo: lead.assignedTo,
      createdBy: lead.createdBy,
    };
  }

  // Strictly hide other Sales employee's private data & identity from Sales users
  return basic;
}

async function logActivity({
  companyId,
  leadId,
  user,
  type,
  title,
  description = '',
  previousStatus = null,
  newStatus = null,
  followUpDate = null,
  followUpCompleted = false,
  metadata = {},
}) {
  return SalesLeadActivity.create({
    companyId,
    leadId,
    employeeId: user.id,
    employeeName: user.name || user.email,
    type,
    title,
    description,
    previousStatus,
    newStatus,
    followUpDate,
    followUpCompleted,
    metadata,
  });
}

// 1. CHECK DUPLICATE (Live warning before submission)
exports.checkDuplicate = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context is required.' });
    }

    const { email, phone, excludeLeadId, leadName, companyName } = req.query;
    if (!email && !phone && !(leadName && companyName)) {
      return res.json({ success: true, exists: false, existingLead: null });
    }

    const existing = await findDuplicateLead({ companyId, email, phone, leadName, companyName, excludeLeadId });
    if (!existing) {
      return res.json({ success: true, exists: false, existingLead: null });
    }

    return res.json({
      success: true,
      exists: true,
      existingLead: formatDuplicatePreview(existing, req.user),
    });
  } catch (error) {
    console.error('Check duplicate error:', error);
    res.status(500).json({ success: false, message: 'Server error checking duplicate lead' });
  }
};

// 2. DASHBOARD STATS (Sales personal stats or Admin overview)
exports.getDashboardStats = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    if (!companyId && !isSuperAdminRole(req.user.role)) {
      return res.status(400).json({ success: false, message: 'Company setup required.' });
    }

    const match = { isArchived: false, ...REAL_LEADS_ONLY };
    if (companyId) match.companyId = companyId;

    if (req.user.role === 'company_sales') {
      match.assignedTo = new mongoose.Types.ObjectId(req.user.id);
    } else if (req.query.employeeId && mongoose.Types.ObjectId.isValid(req.query.employeeId)) {
      match.assignedTo = new mongoose.Types.ObjectId(req.query.employeeId);
    }

    const [statusCounts, valueStats, upcomingFollowUps, recentActivities] = await Promise.all([
      SalesLead.aggregate([
        { $match: match },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      SalesLead.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            totalPipelineValue: { $sum: { $ifNull: ['$estimatedDealValue', 0] } },
            convertedValue: {
              $sum: {
                $cond: [{ $eq: ['$status', 'Converted'] }, { $ifNull: ['$estimatedDealValue', 0] }, 0],
              },
            },
          },
        },
      ]),
      SalesLead.find({
        ...match,
        nextFollowUpDate: { $ne: null },
        status: { $nin: TERMINAL_STATUSES },
      })
        .sort({ nextFollowUpDate: 1 })
        .limit(8)
        .select('leadName companyName contactPersonName email phone status priority nextFollowUpDate estimatedDealValue')
        .lean(),
      SalesLeadActivity.find({
        ...(companyId ? { companyId } : {}),
        ...(req.user.role === 'company_sales' ? { employeeId: new mongoose.Types.ObjectId(req.user.id) } : {}),
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('leadId', 'leadName companyName status')
        .lean(),
    ]);

    const byStatus = {};
    for (const st of LEAD_STATUSES) byStatus[st] = 0;
    let totalLeads = 0;
    for (const row of statusCounts) {
      const key = normalizeStatus(row._id);
      byStatus[key] = (byStatus[key] || 0) + row.count;
      totalLeads += row.count;
    }

    const convertedLeads = byStatus['Converted'] || 0;
    const notConvertedLeads = byStatus['Not Converted'] || 0;
    const conversionRate = totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(1)) : 0;

    res.json({
      success: true,
      stats: {
        totalLeads,
        newLeads: byStatus['New'] || 0,
        contactedLeads: byStatus['Contacted'] || 0,
        followUpLeads: byStatus['Follow-up'] || 0,
        convertedLeads,
        notConvertedLeads,
        pendingLeads: Math.max(0, totalLeads - convertedLeads - notConvertedLeads),
        conversionRate,
        totalPipelineValue: valueStats[0]?.totalPipelineValue || 0,
        convertedValue: valueStats[0]?.convertedValue || 0,
      },
      upcomingFollowUps,
      recentActivities,
    });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching dashboard stats' });
  }
};

// 3. LIST LEADS (Strictly scoped by role)
exports.getLeads = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    if (!companyId && !isSuperAdminRole(req.user.role)) {
      return res.status(400).json({ success: false, message: 'Company setup required.' });
    }

    const query = { isArchived: false };
    if (companyId) query.companyId = companyId;

    // Strict RBAC: Sales employee can ONLY see leads assigned to them
    if (req.user.role === 'company_sales') {
      query.assignedTo = new mongoose.Types.ObjectId(req.user.id);
    } else if (req.query.employeeId && req.query.employeeId !== 'all' && mongoose.Types.ObjectId.isValid(req.query.employeeId)) {
      query.assignedTo = new mongoose.Types.ObjectId(req.query.employeeId);
    }

    const statusFilter = parseStatusFilter(req.query.status);
    if (statusFilter.error) {
      return res.status(400).json({ success: false, message: statusFilter.error });
    }
    if (statusFilter.value) {
      query.status = statusFilter.value;
    }
    if (req.query.priority && req.query.priority !== 'all') {
      query.priority = req.query.priority;
    }
    if (req.query.source && req.query.source !== 'all') {
      query.leadSource = req.query.source;
    }

    if (req.query.dateFrom || req.query.dateTo) {
      query.createdAt = {};
      if (req.query.dateFrom) query.createdAt.$gte = new Date(req.query.dateFrom);
      if (req.query.dateTo) {
        const end = new Date(req.query.dateTo);
        end.setHours(23, 59, 59, 999);
        query.createdAt.$lte = end;
      }
    }

    // Follow-up filter
    if (req.query.followUp) {
      const now = new Date();
      const startOfToday = new Date(now);
      startOfToday.setHours(0, 0, 0, 0);
      const endOfToday = new Date(now);
      endOfToday.setHours(23, 59, 59, 999);

      if (req.query.followUp === 'scheduled') {
        query.$or = [
          { nextFollowUpDate: { $ne: null } },
          { status: 'Follow-up' },
        ];
      } else if (req.query.followUp === 'today') {
        query.nextFollowUpDate = { $gte: startOfToday, $lte: endOfToday };
      } else if (req.query.followUp === 'overdue') {
        query.nextFollowUpDate = { $lt: startOfToday };
        query.status = { $nin: TERMINAL_STATUSES };
      } else if (req.query.followUp === 'upcoming') {
        query.nextFollowUpDate = { $gt: endOfToday };
      }
    }

    if (req.query.search && String(req.query.search).trim()) {
      const rx = new RegExp(escapeRegex(String(req.query.search).trim()), 'i');
      const searchOr = [
        { leadName: rx },
        { contactPersonName: rx },
        { companyName: rx },
        { email: rx },
        { phone: rx },
        { location: rx },
        { industry: rx },
        { serviceInterestedIn: rx },
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchOr }];
        delete query.$or;
      } else {
        query.$or = searchOr;
      }
    }

    let leadsQuery = SalesLead.find(query).sort({ updatedAt: -1 });
    if (isAdminRole(req.user.role)) {
      leadsQuery = leadsQuery
        .populate('assignedTo', 'name email role status')
        .populate('createdBy', 'name email role')
        .populate('companyId', 'name slug');
    } else {
      leadsQuery = leadsQuery.populate('assignedTo', 'name email');
    }

    const leads = await leadsQuery.lean();

    res.json({
      success: true,
      count: leads.length,
      leads,
    });
  } catch (error) {
    console.error('Get leads error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching leads' });
  }
};

// 4. CREATE LEAD (With mandatory duplicate prevention & strict owner assignment)
exports.createLead = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context is required to create a lead.' });
    }

    const {
      leadName,
      contactPersonName,
      email,
      phone,
      companyName,
      location,
      website,
      serviceInterestedIn,
      leadSource,
      industry,
      estimatedDealValue,
      priority,
      description,
      status,
      nextFollowUpDate,
      notes,
      assignedTo,
      allowDuplicate,
    } = req.body;

    if (!leadName || !String(leadName).trim()) {
      return res.status(400).json({ success: false, message: 'Lead Name / Company Name is required.' });
    }
    if (!email || !String(email).trim()) {
      return res.status(400).json({ success: false, message: 'Email Address is required.' });
    }

    const cleanEmail = String(email).toLowerCase().trim();
    const cleanPhone = phone ? String(phone).trim() : '';
    const digits = normalizePhone(cleanPhone);

    // Duplicate check across entire company
    const existingDuplicate = await findDuplicateLead({
      companyId,
      email: cleanEmail,
      phone: cleanPhone,
      leadName,
      companyName,
    });
    // User confirmed "Continue" in the popup: save it, but hold it for Admin approval.
    const savingAsDuplicate = Boolean(existingDuplicate && allowDuplicate === true);
    if (existingDuplicate && !savingAsDuplicate) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: 'A lead with this email address or phone number already exists.',
        existingLead: formatDuplicatePreview(existingDuplicate, req.user),
      });
    }

    const requestedStatus = normalizeStatus(status);
    const finalStatus = LEAD_STATUSES.includes(requestedStatus) ? requestedStatus : 'New';
    const finalSource = LEAD_SOURCES.includes(leadSource) ? leadSource : 'Sales Sourced';
    const finalPriority = LEAD_PRIORITIES.includes(priority) ? priority : 'Medium';

    // Strict ownership enforcement: Sales employee ALWAYS owns leads they create
    let ownerId = req.user.id;
    if (isAdminRole(req.user.role) && assignedTo && mongoose.Types.ObjectId.isValid(assignedTo)) {
      const targetUser = await User.findOne({ _id: assignedTo, companyId }).select('_id').lean();
      if (!targetUser) {
        return res.status(400).json({ success: false, message: 'Selected lead owner does not belong to this company.' });
      }
      ownerId = targetUser._id;
    }

    const parsedFollowUp = nextFollowUpDate ? new Date(nextFollowUpDate) : null;
    const validFollowUp = parsedFollowUp && !Number.isNaN(parsedFollowUp.getTime()) ? parsedFollowUp : null;

    const newLead = await SalesLead.create({
      companyId,
      createdBy: req.user.id,
      assignedTo: ownerId,
      leadName: String(leadName).trim(),
      contactPersonName: contactPersonName ? String(contactPersonName).trim() : '',
      email: cleanEmail,
      phone: cleanPhone,
      normalizedPhone: digits,
      companyName: companyName ? String(companyName).trim() : '',
      location: location ? String(location).trim() : '',
      website: website ? String(website).trim() : '',
      serviceInterestedIn: serviceInterestedIn ? String(serviceInterestedIn).trim() : '',
      leadSource: finalSource,
      industry: industry ? String(industry).trim() : '',
      estimatedDealValue: Number(estimatedDealValue) > 0 ? Number(estimatedDealValue) : 0,
      priority: finalPriority,
      description: description ? String(description).trim() : '',
      status: finalStatus,
      nextFollowUpDate: validFollowUp,
      lastContactedAt: finalStatus !== 'New' ? new Date() : null,
      convertedAt: finalStatus === 'Converted' ? new Date() : null,
      closedAt: TERMINAL_STATUSES.includes(finalStatus) ? new Date() : null,
      notes: notes ? String(notes).trim() : '',
      ...(savingAsDuplicate
        ? {
            duplicateStatus: 'pending',
            duplicateOfLeadId: existingDuplicate._id,
            duplicateApprovalHistory: [{
              action: 'submitted',
              byUserId: req.user.id,
              byName: req.user.name || req.user.email || '',
              comment: 'Submitted after duplicate warning (user chose Continue).',
            }],
          }
        : {}),
    });

    await logActivity({
      companyId,
      leadId: newLead._id,
      user: req.user,
      type: savingAsDuplicate ? 'duplicate_submitted' : 'lead_created',
      title: savingAsDuplicate ? 'Duplicate Lead Submitted for Approval' : 'Lead Created',
      description: savingAsDuplicate
        ? `Lead "${newLead.leadName}" matches existing lead "${existingDuplicate.leadName}". Waiting for Admin approval.`
        : `Lead "${newLead.leadName}" created with initial status "${finalStatus}".`,
      newStatus: finalStatus,
      followUpDate: validFollowUp,
      metadata: savingAsDuplicate ? { duplicateOfLeadId: existingDuplicate._id } : {},
    });

    res.status(201).json({
      success: true,
      message: savingAsDuplicate
        ? 'Duplicate lead saved and sent to Admin for approval.'
        : 'Lead created successfully.',
      duplicatePending: savingAsDuplicate,
      lead: newLead,
    });
  } catch (error) {
    console.error('Create lead error:', error);
    res.status(500).json({ success: false, message: 'Server error creating lead', details: error.message });
  }
};

// 5. GET SINGLE LEAD WITH ACTIVITY HISTORY
exports.getLeadById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID.' });
    }

    const lead = await SalesLead.findById(req.params.id)
      .populate('assignedTo', 'name email role status')
      .populate('createdBy', 'name email role')
      .lean();

    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    // Strict privacy: Sales employee can only view leads assigned to them
    if (req.user.role === 'company_sales' && String(lead.assignedTo?._id || lead.assignedTo) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'You can only view your own leads.' });
    }

    const activities = await SalesLeadActivity.find({ leadId: lead._id })
      .sort({ createdAt: -1 })
      .populate('employeeId', 'name email role')
      .lean();

    let duplicateOf = null;
    if (lead.duplicateOfLeadId && isAdminRole(req.user.role)) {
      duplicateOf = await SalesLead.findById(lead.duplicateOfLeadId)
        .populate('assignedTo', 'name email role')
        .populate('createdBy', 'name email role')
        .lean();
    }

    res.json({
      success: true,
      lead,
      activities,
      duplicateOf,
    });
  } catch (error) {
    console.error('Get lead by id error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching lead details' });
  }
};

// 6. UPDATE LEAD
exports.updateLead = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID.' });
    }

    const lead = await SalesLead.findById(req.params.id);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    if (req.user.role === 'company_sales' && String(lead.assignedTo) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'You can only edit your own leads.' });
    }

    const {
      leadName,
      contactPersonName,
      email,
      phone,
      companyName,
      location,
      website,
      serviceInterestedIn,
      leadSource,
      industry,
      estimatedDealValue,
      priority,
      description,
      status,
      nextFollowUpDate,
      notes,
      assignedTo,
    } = req.body;

    if (status !== undefined && status !== null && status !== '') {
      const requested = normalizeStatus(status);
      if (requested !== normalizeStatus(lead.status)) {
        const transitionError = getTransitionError(lead.status, requested, lead);
        if (transitionError) {
          return res.status(400).json({ success: false, message: transitionError });
        }
      }
    }

    const nextEmail = email !== undefined ? String(email).toLowerCase().trim() : lead.email;
    const nextPhone = phone !== undefined ? String(phone).trim() : lead.phone;

    if (!nextEmail) {
      return res.status(400).json({ success: false, message: 'Email Address cannot be empty.' });
    }

    if (nextEmail !== lead.email || normalizePhone(nextPhone) !== lead.normalizedPhone) {
      const duplicate = await findDuplicateLead({
        companyId: lead.companyId,
        email: nextEmail,
        phone: nextPhone,
        excludeLeadId: lead._id,
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          duplicate: true,
          message: 'Another lead with this email address or phone number already exists.',
          existingLead: formatDuplicatePreview(duplicate, req.user),
        });
      }
    }

    const previousStatus = lead.status;
    const previousFollowUp = lead.nextFollowUpDate ? lead.nextFollowUpDate.toISOString() : null;
    const previousOwner = String(lead.assignedTo);

    if (leadName !== undefined && String(leadName).trim()) lead.leadName = String(leadName).trim();
    if (contactPersonName !== undefined) lead.contactPersonName = String(contactPersonName).trim();
    lead.email = nextEmail;
    lead.phone = nextPhone;
    lead.normalizedPhone = normalizePhone(nextPhone);
    if (companyName !== undefined) lead.companyName = String(companyName).trim();
    if (location !== undefined) lead.location = String(location).trim();
    if (website !== undefined) lead.website = String(website).trim();
    if (serviceInterestedIn !== undefined) lead.serviceInterestedIn = String(serviceInterestedIn).trim();
    if (leadSource !== undefined && LEAD_SOURCES.includes(leadSource)) lead.leadSource = leadSource;
    if (industry !== undefined) lead.industry = String(industry).trim();
    if (estimatedDealValue !== undefined) {
      lead.estimatedDealValue = Number(estimatedDealValue) >= 0 ? Number(estimatedDealValue) : 0;
    }
    if (priority !== undefined && LEAD_PRIORITIES.includes(priority)) lead.priority = priority;
    if (description !== undefined) lead.description = String(description).trim();
    if (notes !== undefined) lead.notes = String(notes);

    if (status !== undefined && status !== null && status !== '') {
      const requested = normalizeStatus(status);
      if (requested !== normalizeStatus(lead.status)) {
        applyStatusToLead(lead, requested);
      }
    }

    if (nextFollowUpDate !== undefined) {
      if (!nextFollowUpDate) {
        lead.nextFollowUpDate = null;
      } else {
        const dt = new Date(nextFollowUpDate);
        if (!Number.isNaN(dt.getTime())) {
          lead.nextFollowUpDate = dt;
        }
      }
    }

    // Only Admin can reassign lead ownership
    let ownerChangedTo = null;
    if (isAdminRole(req.user.role) && assignedTo && mongoose.Types.ObjectId.isValid(assignedTo) && String(assignedTo) !== previousOwner) {
      const newOwner = await User.findOne({ _id: assignedTo, companyId: lead.companyId }).select('name email').lean();
      if (!newOwner) {
        return res.status(400).json({ success: false, message: 'Target employee does not belong to this company.' });
      }
      lead.assignedTo = newOwner._id;
      ownerChangedTo = newOwner;
    }

    await lead.save();

    if (lead.status !== previousStatus) {
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'status_change',
        title: `Status changed from ${previousStatus} to ${lead.status}`,
        description: `Lead status updated from "${previousStatus}" to "${lead.status}".`,
        previousStatus,
        newStatus: lead.status,
      });
    }

    const newFollowUpIso = lead.nextFollowUpDate ? lead.nextFollowUpDate.toISOString() : null;
    if (newFollowUpIso !== previousFollowUp && lead.nextFollowUpDate) {
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'follow_up_scheduled',
        title: 'Follow-up Scheduled',
        description: `Next follow-up scheduled for ${lead.nextFollowUpDate.toLocaleDateString('en-US', { dateStyle: 'medium' })}.`,
        followUpDate: lead.nextFollowUpDate,
      });
    }

    if (ownerChangedTo) {
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'ownership_changed',
        title: `Lead assigned to ${ownerChangedTo.name}`,
        description: `Lead ownership transferred to ${ownerChangedTo.name} (${ownerChangedTo.email}).`,
        metadata: { previousOwnerId: previousOwner, newOwnerId: ownerChangedTo._id },
      });
    }

    if (lead.status === previousStatus && newFollowUpIso === previousFollowUp && !ownerChangedTo) {
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'lead_updated',
        title: 'Lead Details Updated',
        description: `Lead information updated for "${lead.leadName}".`,
      });
    }

    const populated = await SalesLead.findById(lead._id)
      .populate('assignedTo', 'name email role status')
      .populate('createdBy', 'name email role')
      .lean();

    res.json({
      success: true,
      message: 'Lead updated successfully.',
      lead: populated,
    });
  } catch (error) {
    console.error('Update lead error:', error);
    res.status(500).json({ success: false, message: 'Server error updating lead' });
  }
};

// 7. QUICK UPDATE STATUS
exports.updateLeadStatus = async (req, res) => {
  try {
    const { status, note, nextFollowUpDate } = req.body;
    if (!LEAD_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `Invalid lead status. Allowed: ${LEAD_STATUSES.join(', ')}.` });
    }

    const lead = await SalesLead.findById(req.params.id);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    if (req.user.role === 'company_sales' && String(lead.assignedTo) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'You can only update your own leads.' });
    }

    const transitionError = getTransitionError(lead.status, status, lead);
    if (transitionError) {
      return res.status(400).json({ success: false, message: transitionError });
    }

    const previousStatus = normalizeStatus(lead.status);
    applyStatusToLead(lead, status);
    if (status !== 'New') {
      lead.lastContactedAt = new Date();
    }

    if (nextFollowUpDate !== undefined) {
      lead.nextFollowUpDate = nextFollowUpDate ? new Date(nextFollowUpDate) : null;
    }

    await lead.save();

    await logActivity({
      companyId: lead.companyId,
      leadId: lead._id,
      user: req.user,
      type: 'status_change',
      title: `Status changed from ${previousStatus} to ${status}`,
      description: note && String(note).trim() ? String(note).trim() : `Status changed from "${previousStatus}" to "${status}".`,
      previousStatus,
      newStatus: status,
      followUpDate: lead.nextFollowUpDate,
      metadata: { note: note ? String(note).trim() : '' },
    });

    res.json({
      success: true,
      message: `Lead status updated to ${status}.`,
      lead,
    });
  } catch (error) {
    console.error('Update lead status error:', error);
    res.status(500).json({ success: false, message: 'Server error updating lead status' });
  }
};

// 7a. ADMIN: LIST DUPLICATE LEADS FOR APPROVAL
exports.getDuplicateApprovals = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const query = { isArchived: false };
    if (companyId) query.companyId = companyId;
    const st = req.query.status;
    query.duplicateStatus = !st || st === 'pending'
      ? 'pending'
      : st === 'all'
        ? { $ne: 'none' }
        : ['approved', 'rejected'].includes(st) ? st : 'pending';

    const leads = await SalesLead.find(query)
      .sort({ createdAt: -1 })
      .populate('assignedTo', 'name email')
      .populate('createdBy', 'name email')
      .populate({ path: 'duplicateOfLeadId', populate: { path: 'assignedTo', select: 'name email' } })
      .lean();

    res.json({ success: true, count: leads.length, leads });
  } catch (error) {
    console.error('Get duplicate approvals error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching duplicate approvals' });
  }
};

// 7a-2. ADMIN: APPROVE / REJECT A DUPLICATE LEAD
exports.decideDuplicateLead = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID.' });
    }
    const decision = req.body.decision;
    const comment = req.body.comment ? String(req.body.comment).trim() : '';
    if (!['approve', 'reject'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Decision must be approve or reject.' });
    }

    const lead = await SalesLead.findById(req.params.id);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }
    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }
    if (lead.duplicateStatus !== 'pending') {
      return res.status(400).json({ success: false, message: 'This lead is not waiting for duplicate approval.' });
    }

    const adminName = req.user.name || req.user.email || '';
    const previousOwner = String(lead.assignedTo);
    let newOwner = null;
    let retiredLead = null;
    let retireSkippedReason = '';

    if (decision === 'approve') {
      const { assignToUserId, status } = req.body;
      if (assignToUserId && mongoose.Types.ObjectId.isValid(assignToUserId) && String(assignToUserId) !== previousOwner) {
        newOwner = await User.findOne({ _id: assignToUserId, companyId: lead.companyId }).select('name email').lean();
        if (!newOwner) {
          return res.status(400).json({ success: false, message: 'Selected owner does not belong to this company.' });
        }
        lead.assignedTo = newOwner._id;
      }
      if (status && normalizeStatus(status) !== normalizeStatus(lead.status)) {
        const next = normalizeStatus(status);
        if (!OPEN_STATUSES.includes(next)) {
          return res.status(400).json({ success: false, message: `Status must be one of: ${OPEN_STATUSES.join(', ')}.` });
        }
        applyStatusToLead(lead, next);
      }
      lead.duplicateStatus = 'approved';
    } else {
      lead.duplicateStatus = 'rejected';
      lead.inactiveReason = comment
        ? `Duplicate rejected by Admin: ${comment}`
        : 'Duplicate rejected by Admin. The existing lead remains the active one.';
    }

    lead.duplicateApprovalHistory.push({
      action: decision === 'approve' ? 'approved' : 'rejected',
      byUserId: req.user.id,
      byName: adminName,
      comment,
    });
    // Only ONE of the two leads stays active. On approve the old lead becomes inactive
    // (still visible, locked, with the reason shown to its owner). It is not archived or deleted.
    if (decision === 'approve' && lead.duplicateOfLeadId) {
      const original = await SalesLead.findById(lead.duplicateOfLeadId);
      if (original && !original.isArchived && original.duplicateStatus !== 'superseded') {
        if (normalizeStatus(original.status) === 'Converted') {
          retireSkippedReason = 'The existing lead is Converted, so it was kept active.';
        } else {
          const reasonText = `Replaced by approved duplicate lead "${lead.leadName}" on ${new Date().toLocaleDateString('en-US', { dateStyle: 'medium' })}.${comment ? ` Admin comment: ${comment}` : ''}`;
          original.duplicateStatus = 'superseded';
          original.inactiveReason = reasonText;
          original.mergedInto = lead._id;
          original.duplicateApprovalHistory.push({
            action: 'approved',
            byUserId: req.user.id,
            byName: adminName,
            comment: `Made inactive: ${reasonText}`,
          });
          await original.save();
          lead.mergedFromIds = [...(lead.mergedFromIds || []), original._id];
          retiredLead = original;

          await DuplicateLeadRequest.updateMany(
            { existingLeadId: original._id, status: 'pending' },
            { $set: { status: 'merged', resolvedBy: req.user.id, resolvedAt: new Date(), adminNotes: `Replaced by approved duplicate lead ${lead.leadName}` } }
          );
          await logActivity({
            companyId: original.companyId,
            leadId: original._id,
            user: req.user,
            type: 'duplicate_approved',
            title: 'Lead made inactive: replaced by approved duplicate',
            description: reasonText,
            metadata: { replacedByLeadId: lead._id, comment },
          });
        }
      }
    }

    await lead.save();

    await logActivity({
      companyId: lead.companyId,
      leadId: lead._id,
      user: req.user,
      type: decision === 'approve' ? 'duplicate_approved' : 'duplicate_rejected',
      title: decision === 'approve' ? 'Duplicate Lead Approved' : 'Duplicate Lead Rejected',
      description: comment || (decision === 'approve' ? 'Admin approved this duplicate lead.' : 'Admin rejected this duplicate lead.'),
      newStatus: lead.status,
      metadata: {
        comment,
        ...(retiredLead ? { retiredLeadId: retiredLead._id } : {}),
        ...(newOwner ? { previousOwnerId: previousOwner, newOwnerId: newOwner._id } : {}),
      },
    });

    res.json({
      success: true,
      message: decision === 'approve'
        ? `Duplicate lead approved.${retiredLead ? ' The old lead is now inactive.' : ''}${retireSkippedReason ? ` ${retireSkippedReason}` : ''}`
        : 'Duplicate lead rejected (Duplicate Rejected).',
      lead,
    });
  } catch (error) {
    console.error('Decide duplicate lead error:', error);
    res.status(500).json({ success: false, message: 'Server error saving duplicate decision' });
  }
};

// 7b. ADMIN: REOPEN A CLOSED (Converted / Not Converted) LEAD
exports.reopenLead = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid lead ID.' });
    }
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only an Admin can reopen a closed lead.' });
    }

    const targetStatus = req.body.status ? String(req.body.status) : 'Follow-up';
    const note = req.body.note ? String(req.body.note).trim() : '';

    if (!OPEN_STATUSES.includes(targetStatus)) {
      return res.status(400).json({ success: false, message: `A lead can only be reopened to: ${OPEN_STATUSES.join(', ')}.` });
    }
    if (!note) {
      return res.status(400).json({ success: false, message: 'A reason is required to reopen a closed lead.' });
    }

    const lead = await SalesLead.findById(req.params.id);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }
    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }
    if (!isTerminalStatus(lead.status)) {
      return res.status(400).json({ success: false, message: 'Only closed (Converted / Not Converted) leads can be reopened.' });
    }

    const previousStatus = normalizeStatus(lead.status);
    applyStatusToLead(lead, targetStatus);
    await lead.save();

    await logActivity({
      companyId: lead.companyId,
      leadId: lead._id,
      user: req.user,
      type: 'lead_reopened',
      title: `Lead reopened from ${previousStatus} to ${targetStatus}`,
      description: note,
      previousStatus,
      newStatus: targetStatus,
      metadata: { note, reopened: true },
    });

    res.json({
      success: true,
      message: `Lead reopened as ${targetStatus}.`,
      lead,
    });
  } catch (error) {
    console.error('Reopen lead error:', error);
    res.status(500).json({ success: false, message: 'Server error reopening lead' });
  }
};

// 8. ADD FOLLOW-UP / ACTIVITY NOTE
exports.addLeadActivity = async (req, res) => {
  try {
    const { type, title, description, nextFollowUpDate, markCompleted, newStatus } = req.body;
    if (!description || !String(description).trim()) {
      return res.status(400).json({ success: false, message: 'Activity / follow-up note is required.' });
    }

    const lead = await SalesLead.findById(req.params.id);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!isSuperAdminRole(req.user.role) && String(lead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    if (req.user.role === 'company_sales' && String(lead.assignedTo) !== String(req.user.id)) {
      return res.status(403).json({ success: false, message: 'You can only add activities to your own leads.' });
    }

    const requestedNewStatus = newStatus ? normalizeStatus(newStatus) : null;
    if (requestedNewStatus && requestedNewStatus !== normalizeStatus(lead.status)) {
      const transitionError = getTransitionError(lead.status, requestedNewStatus, lead);
      if (transitionError) {
        return res.status(400).json({ success: false, message: transitionError });
      }
    }

    const previousStatus = lead.status;
    lead.lastContactedAt = new Date();

    if (nextFollowUpDate !== undefined) {
      lead.nextFollowUpDate = nextFollowUpDate ? new Date(nextFollowUpDate) : null;
    } else if (markCompleted) {
      lead.nextFollowUpDate = null;
    }

    if (requestedNewStatus && requestedNewStatus !== normalizeStatus(lead.status)) {
      applyStatusToLead(lead, requestedNewStatus);
    }

    await lead.save();

    const activityType = markCompleted
      ? 'follow_up_completed'
      : ['follow_up_note', 'follow_up_scheduled', 'follow_up_completed'].includes(type)
        ? type
        : 'follow_up_note';

    const activity = await logActivity({
      companyId: lead.companyId,
      leadId: lead._id,
      user: req.user,
      type: activityType,
      title: title && String(title).trim()
        ? String(title).trim()
        : markCompleted
          ? 'Follow-up Completed'
          : 'Follow-up Note Added',
      description: String(description).trim(),
      previousStatus: lead.status !== previousStatus ? previousStatus : null,
      newStatus: lead.status !== previousStatus ? lead.status : null,
      followUpDate: lead.nextFollowUpDate,
      followUpCompleted: Boolean(markCompleted || activityType === 'follow_up_completed'),
    });

    if (lead.status !== previousStatus) {
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'status_change',
        title: `Status changed from ${previousStatus} to ${lead.status}`,
        description: `Updated during follow-up: ${String(description).trim()}`,
        previousStatus,
        newStatus: lead.status,
      });
    }

    res.status(201).json({
      success: true,
      message: 'Follow-up activity recorded.',
      activity,
      lead,
    });
  } catch (error) {
    console.error('Add lead activity error:', error);
    res.status(500).json({ success: false, message: 'Server error recording activity' });
  }
};

// 9. GET MY ACTIVITIES (Sales employee's personal activity log)
exports.getMyActivities = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const query = {};
    if (companyId) query.companyId = companyId;

    if (req.user.role === 'company_sales') {
      query.employeeId = new mongoose.Types.ObjectId(req.user.id);
    } else if (req.query.employeeId && mongoose.Types.ObjectId.isValid(req.query.employeeId)) {
      query.employeeId = new mongoose.Types.ObjectId(req.query.employeeId);
    }

    if (req.query.type && req.query.type !== 'all') {
      query.type = req.query.type;
    }

    if (req.query.dateFrom || req.query.dateTo) {
      query.createdAt = {};
      if (req.query.dateFrom) query.createdAt.$gte = new Date(req.query.dateFrom);
      if (req.query.dateTo) {
        const end = new Date(req.query.dateTo);
        end.setHours(23, 59, 59, 999);
        query.createdAt.$lte = end;
      }
    }

    const activities = await SalesLeadActivity.find(query)
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('leadId', 'leadName companyName email phone status assignedTo')
      .lean();

    // Filter out any lead activities if lead was reassigned away from Sales user (strict privacy)
    const filtered = req.user.role === 'company_sales'
      ? activities.filter((a) => !a.leadId || String(a.leadId.assignedTo) === String(req.user.id))
      : activities;

    res.json({
      success: true,
      count: filtered.length,
      activities: filtered,
    });
  } catch (error) {
    console.error('Get my activities error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching activities' });
  }
};

// 10. CREATE DUPLICATE / OWNERSHIP REVIEW REQUEST
exports.createDuplicateRequest = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context is required.' });
    }

    const { existingLeadId, submittedData, reason, requestType } = req.body;
    if (!existingLeadId || !mongoose.Types.ObjectId.isValid(existingLeadId)) {
      return res.status(400).json({ success: false, message: 'Valid existing lead ID is required.' });
    }

    const existingLead = await SalesLead.findOne({ _id: existingLeadId, companyId, isArchived: false }).lean();
    if (!existingLead) {
      return res.status(404).json({ success: false, message: 'Existing lead not found.' });
    }

    if (String(existingLead.assignedTo) === String(req.user.id)) {
      return res.status(400).json({ success: false, message: 'You already own this lead.' });
    }

    const existingPending = await DuplicateLeadRequest.findOne({
      companyId,
      existingLeadId: existingLead._id,
      requestedBy: req.user.id,
      status: 'pending',
    });

    if (existingPending) {
      return res.status(400).json({
        success: false,
        message: 'You already have a pending ownership/review request for this lead.',
      });
    }

    const request = await DuplicateLeadRequest.create({
      companyId,
      existingLeadId: existingLead._id,
      currentOwnerId: existingLead.assignedTo,
      requestedBy: req.user.id,
      submittedData: submittedData || {},
      reason: reason ? String(reason).trim() : 'Duplicate contact/company encountered during lead creation.',
      requestType: requestType === 'duplicate_review' ? 'duplicate_review' : 'ownership_request',
      status: 'pending',
    });

    res.status(201).json({
      success: true,
      message: 'Ownership & duplicate review request submitted to Admin.',
      request,
    });
  } catch (error) {
    console.error('Create duplicate request error:', error);
    res.status(500).json({ success: false, message: 'Server error submitting review request' });
  }
};

// 11. GET MY DUPLICATE REQUESTS (Sales sees only their own submitted requests)
exports.getMyDuplicateRequests = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const requests = await DuplicateLeadRequest.find({
      companyId,
      requestedBy: req.user.id,
    })
      .sort({ createdAt: -1 })
      .populate('existingLeadId', 'leadName companyName email phone status')
      .lean();

    res.json({
      success: true,
      count: requests.length,
      requests,
    });
  } catch (error) {
    console.error('Get my duplicate requests error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching your duplicate requests' });
  }
};

// 12. ADMIN: GET ALL DUPLICATE / OWNERSHIP REQUESTS
exports.getAdminDuplicateRequests = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const query = {};
    if (companyId) query.companyId = companyId;
    if (req.query.status && req.query.status !== 'all') {
      query.status = req.query.status;
    }

    const requests = await DuplicateLeadRequest.find(query)
      .sort({ createdAt: -1 })
      .populate('existingLeadId')
      .populate('currentOwnerId', 'name email role')
      .populate('requestedBy', 'name email role')
      .populate('resolvedBy', 'name email')
      .lean();

    res.json({
      success: true,
      count: requests.length,
      requests,
    });
  } catch (error) {
    console.error('Get admin duplicate requests error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching duplicate review requests' });
  }
};

// 13. ADMIN: RESOLVE DUPLICATE / OWNERSHIP REQUEST
exports.resolveDuplicateRequest = async (req, res) => {
  try {
    const { action, assignToUserId, adminNotes } = req.body;
    if (!['retain', 'merge', 'reassign', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid resolution action.' });
    }

    const request = await DuplicateLeadRequest.findById(req.params.id);
    if (!request) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    if (!isSuperAdminRole(req.user.role) && String(request.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const lead = await SalesLead.findById(request.existingLeadId);
    if (!lead || lead.isArchived) {
      return res.status(404).json({ success: false, message: 'Target lead no longer exists.' });
    }

    const requester = await User.findById(request.requestedBy).select('name email').lean();

    if (action === 'retain') {
      request.status = 'retained';
      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'lead_updated',
        title: 'Duplicate Review: Existing Lead Retained',
        description: adminNotes || `Admin retained existing lead ownership following review request from ${requester?.name || 'Sales user'}.`,
      });
    } else if (action === 'reassign') {
      const targetUserId = assignToUserId || request.requestedBy;
      const newOwner = await User.findOne({ _id: targetUserId, companyId: lead.companyId }).select('name email').lean();
      if (!newOwner) {
        return res.status(400).json({ success: false, message: 'Target employee not found in this company.' });
      }
      const prevOwnerId = String(lead.assignedTo);
      lead.assignedTo = newOwner._id;
      await lead.save();
      request.status = 'reassigned';

      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'ownership_changed',
        title: `Ownership Reassigned to ${newOwner.name}`,
        description: adminNotes || `Admin reassigned lead ownership to ${newOwner.name} (${newOwner.email}).`,
        metadata: { previousOwnerId: prevOwnerId, newOwnerId: newOwner._id },
      });
    } else if (action === 'merge') {
      const sub = request.submittedData || {};
      const fillableFields = [
        'contactPersonName',
        'phone',
        'companyName',
        'location',
        'website',
        'serviceInterestedIn',
        'industry',
        'description',
      ];
      for (const field of fillableFields) {
        if (!lead[field] && sub[field]) {
          lead[field] = String(sub[field]).trim();
        }
      }
      if ((!lead.estimatedDealValue || lead.estimatedDealValue === 0) && Number(sub.estimatedDealValue) > 0) {
        lead.estimatedDealValue = Number(sub.estimatedDealValue);
      }
      if (lead.phone && !lead.normalizedPhone) {
        lead.normalizedPhone = normalizePhone(lead.phone);
      }
      if (sub.notes && String(sub.notes).trim()) {
        const prefix = `[Merged Note from ${requester?.name || 'Sales'} on ${new Date().toLocaleDateString()}]: `;
        lead.notes = lead.notes ? `${lead.notes}\n\n${prefix}${String(sub.notes).trim()}` : `${prefix}${String(sub.notes).trim()}`;
      }
      if (assignToUserId && mongoose.Types.ObjectId.isValid(assignToUserId)) {
        const newOwner = await User.findOne({ _id: assignToUserId, companyId: lead.companyId }).select('_id name').lean();
        if (newOwner) {
          lead.assignedTo = newOwner._id;
        }
      }
      await lead.save();
      request.status = 'merged';

      await logActivity({
        companyId: lead.companyId,
        leadId: lead._id,
        user: req.user,
        type: 'lead_merged',
        title: 'Duplicate Submission Merged',
        description: adminNotes || `Merged duplicate submission details from ${requester?.name || 'Sales'} into this lead while preserving history.`,
        metadata: { requestId: request._id, requestedBy: request.requestedBy },
      });
    } else if (action === 'reject') {
      request.status = 'rejected';
    }

    request.adminNotes = adminNotes ? String(adminNotes).trim() : '';
    request.resolvedBy = req.user.id;
    request.resolvedAt = new Date();
    await request.save();

    res.json({
      success: true,
      message: `Duplicate request marked as ${request.status}.`,
      request,
    });
  } catch (error) {
    console.error('Resolve duplicate request error:', error);
    res.status(500).json({ success: false, message: 'Server error resolving duplicate request' });
  }
};

// 14. ADMIN: DIRECTLY MERGE TWO EXISTING LEADS (Preserving all activity history)
exports.mergeLeads = async (req, res) => {
  try {
    const { sourceLeadId, targetLeadId, assignToUserId } = req.body;
    if (!mongoose.Types.ObjectId.isValid(sourceLeadId) || !mongoose.Types.ObjectId.isValid(targetLeadId)) {
      return res.status(400).json({ success: false, message: 'Valid sourceLeadId and targetLeadId are required.' });
    }
    if (String(sourceLeadId) === String(targetLeadId)) {
      return res.status(400).json({ success: false, message: 'Cannot merge a lead into itself.' });
    }

    const [sourceLead, targetLead] = await Promise.all([
      SalesLead.findById(sourceLeadId),
      SalesLead.findById(targetLeadId),
    ]);

    if (!sourceLead || !targetLead || sourceLead.isArchived || targetLead.isArchived) {
      return res.status(404).json({ success: false, message: 'One or both leads not found.' });
    }
    if (String(sourceLead.companyId) !== String(targetLead.companyId)) {
      return res.status(400).json({ success: false, message: 'Cannot merge leads from different companies.' });
    }
    if (!isSuperAdminRole(req.user.role) && String(targetLead.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    // Merge blank fields
    const fields = ['contactPersonName', 'phone', 'companyName', 'location', 'website', 'serviceInterestedIn', 'industry', 'description'];
    for (const f of fields) {
      if (!targetLead[f] && sourceLead[f]) targetLead[f] = sourceLead[f];
    }
    if (!targetLead.normalizedPhone && targetLead.phone) {
      targetLead.normalizedPhone = normalizePhone(targetLead.phone);
    }
    if ((!targetLead.estimatedDealValue || targetLead.estimatedDealValue === 0) && sourceLead.estimatedDealValue > 0) {
      targetLead.estimatedDealValue = sourceLead.estimatedDealValue;
    }
    if (sourceLead.notes && sourceLead.notes.trim()) {
      targetLead.notes = targetLead.notes
        ? `${targetLead.notes}\n\n[Merged from ${sourceLead.leadName}]: ${sourceLead.notes}`
        : sourceLead.notes;
    }
    if (assignToUserId && mongoose.Types.ObjectId.isValid(assignToUserId)) {
      const owner = await User.findOne({ _id: assignToUserId, companyId: targetLead.companyId }).select('_id').lean();
      if (owner) targetLead.assignedTo = owner._id;
    }

    targetLead.mergedFromIds = [...(targetLead.mergedFromIds || []), sourceLead._id];
    await targetLead.save();

    // Transfer ALL activity history from sourceLead to targetLead
    await SalesLeadActivity.updateMany(
      { leadId: sourceLead._id },
      { $set: { leadId: targetLead._id } }
    );

    sourceLead.isArchived = true;
    sourceLead.mergedInto = targetLead._id;
    await sourceLead.save();

    await DuplicateLeadRequest.updateMany(
      { existingLeadId: sourceLead._id, status: 'pending' },
      { $set: { status: 'merged', resolvedBy: req.user.id, resolvedAt: new Date(), adminNotes: `Merged into lead ${targetLead.leadName}` } }
    );

    await logActivity({
      companyId: targetLead.companyId,
      leadId: targetLead._id,
      user: req.user,
      type: 'lead_merged',
      title: `Merged Lead "${sourceLead.leadName}" into "${targetLead.leadName}"`,
      description: 'All activity history and non-empty fields preserved in target lead.',
      metadata: { sourceLeadId: sourceLead._id },
    });

    res.json({
      success: true,
      message: 'Leads merged successfully with all activity history preserved.',
      lead: targetLead,
    });
  } catch (error) {
    console.error('Merge leads error:', error);
    res.status(500).json({ success: false, message: 'Server error merging leads' });
  }
};

// 15. ADMIN: SALES TEAM OVERVIEW (Sales employees + lead metrics)
exports.getSalesTeam = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const userQuery = { role: 'company_sales' };
    if (companyId) userQuery.companyId = companyId;

    const salesUsers = await User.find(userQuery)
      .select('-password -mfaSecret -setupToken -emailOtp')
      .sort({ createdAt: -1 })
      .lean();

    const userIds = salesUsers.map((u) => u._id);

    const leadStats = await SalesLead.aggregate([
      {
        $match: {
          ...(companyId ? { companyId } : {}),
          assignedTo: { $in: userIds },
          isArchived: false,
          ...REAL_LEADS_ONLY,
        },
      },
      {
        $group: {
          _id: '$assignedTo',
          totalLeads: { $sum: 1 },
          convertedLeads: {
            $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] },
          },
          notConvertedLeads: {
            $sum: { $cond: [{ $eq: ['$status', 'Not Converted'] }, 1, 0] },
          },
          estimatedDealValue: { $sum: { $ifNull: ['$estimatedDealValue', 0] } },
        },
      },
    ]);

    const statsMap = new Map(leadStats.map((s) => [String(s._id), s]));

    const team = salesUsers.map((u) => {
      const s = statsMap.get(String(u._id)) || {
        totalLeads: 0,
        convertedLeads: 0,
        notConvertedLeads: 0,
        estimatedDealValue: 0,
      };
      const pendingLeads = Math.max(0, s.totalLeads - s.convertedLeads - s.notConvertedLeads);
      const effectiveStatus =
        u.status === 'inactive'
          ? 'inactive'
          : !u.mustChangePassword && u.inviteAccepted
            ? 'active'
            : 'pending';

      return {
        ...u,
        status: effectiveStatus,
        totalLeads: s.totalLeads,
        convertedLeads: s.convertedLeads,
        notConvertedLeads: s.notConvertedLeads,
        pendingLeads,
        estimatedDealValue: s.estimatedDealValue,
        conversionRate: s.totalLeads > 0 ? Number(((s.convertedLeads / s.totalLeads) * 100).toFixed(1)) : 0,
      };
    });

    res.json({
      success: true,
      count: team.length,
      team,
    });
  } catch (error) {
    console.error('Get sales team error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching sales team' });
  }
};

// 16. ADMIN: SALES PERFORMANCE MONITORING
exports.getSalesPerformance = async (req, res) => {
  try {
    const companyId = await resolveCompanyId(req);
    const { dateFrom, dateTo, employeeId, status } = req.query;

    const userQuery = { role: 'company_sales' };
    if (companyId) userQuery.companyId = companyId;
    if (employeeId && employeeId !== 'all' && mongoose.Types.ObjectId.isValid(employeeId)) {
      userQuery._id = new mongoose.Types.ObjectId(employeeId);
    }

    const salesUsers = await User.find(userQuery)
      .select('name email role status createdAt mustChangePassword inviteAccepted')
      .sort({ name: 1 })
      .lean();

    const userIds = salesUsers.map((u) => u._id);

    const leadMatch = {
      isArchived: false,
      ...REAL_LEADS_ONLY,
      ...(companyId ? { companyId } : {}),
      ...(employeeId && employeeId !== 'all' && mongoose.Types.ObjectId.isValid(employeeId)
        ? { assignedTo: new mongoose.Types.ObjectId(employeeId) }
        : { assignedTo: { $in: userIds } }),
    };

    const perfStatus = parseStatusFilter(status);
    if (perfStatus.error) {
      return res.status(400).json({ success: false, message: perfStatus.error });
    }
    if (perfStatus.value) {
      leadMatch.status = perfStatus.value;
    }

    if (dateFrom || dateTo) {
      leadMatch.createdAt = {};
      if (dateFrom) leadMatch.createdAt.$gte = new Date(dateFrom);
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        leadMatch.createdAt.$lte = end;
      }
    }

    const activityMatch = {
      ...(companyId ? { companyId } : {}),
      employeeId: { $in: userIds },
      $or: [{ type: 'follow_up_completed' }, { type: 'follow_up_note' }, { followUpCompleted: true }],
    };
    if (dateFrom || dateTo) {
      activityMatch.createdAt = {};
      if (dateFrom) activityMatch.createdAt.$gte = new Date(dateFrom);
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        activityMatch.createdAt.$lte = end;
      }
    }

    const [leadAgg, followUpAgg, statusAgg, sourceAgg] = await Promise.all([
      SalesLead.aggregate([
        { $match: leadMatch },
        {
          $group: {
            _id: '$assignedTo',
            totalLeadsCreated: { $sum: 1 },
            leadsContacted: {
              $sum: {
                $cond: [
                  { $or: [{ $ne: ['$status', 'New'] }, { $ne: ['$lastContactedAt', null] }] },
                  1,
                  0,
                ],
              },
            },
            followUpLeads: {
              $sum: { $cond: [{ $eq: ['$status', 'Follow-up'] }, 1, 0] },
            },
            convertedLeads: {
              $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] },
            },
            notConvertedLeads: {
              $sum: { $cond: [{ $eq: ['$status', 'Not Converted'] }, 1, 0] },
            },
            estimatedDealValue: { $sum: { $ifNull: ['$estimatedDealValue', 0] } },
            convertedDealValue: {
              $sum: {
                $cond: [{ $eq: ['$status', 'Converted'] }, { $ifNull: ['$estimatedDealValue', 0] }, 0],
              },
            },
          },
        },
      ]),
      SalesLeadActivity.aggregate([
        { $match: activityMatch },
        { $group: { _id: '$employeeId', followUpsCompleted: { $sum: 1 } } },
      ]),
      SalesLead.aggregate([
        { $match: leadMatch },
        { $group: { _id: '$status', count: { $sum: 1 }, value: { $sum: { $ifNull: ['$estimatedDealValue', 0] } } } },
      ]),
      SalesLead.aggregate([
        { $match: leadMatch },
        { $group: { _id: '$leadSource', count: { $sum: 1 } } },
      ]),
    ]);

    const leadMap = new Map(leadAgg.map((r) => [String(r._id), r]));
    const followUpMap = new Map(followUpAgg.map((r) => [String(r._id), r.followUpsCompleted]));

    const employees = salesUsers.map((u) => {
      const m = leadMap.get(String(u._id)) || {
        totalLeadsCreated: 0,
        leadsContacted: 0,
        followUpLeads: 0,
        convertedLeads: 0,
        notConvertedLeads: 0,
        estimatedDealValue: 0,
        convertedDealValue: 0,
      };
      const followUpsCompleted = followUpMap.get(String(u._id)) || 0;
      const conversionRate =
        m.totalLeadsCreated > 0
          ? Number(((m.convertedLeads / m.totalLeadsCreated) * 100).toFixed(1))
          : 0;
      const pendingLeads = Math.max(0, m.totalLeadsCreated - m.convertedLeads - m.notConvertedLeads);

      return {
        employeeId: u._id,
        name: u.name,
        email: u.email,
        status: u.status,
        createdAt: u.createdAt,
        totalLeadsCreated: m.totalLeadsCreated,
        leadsContacted: m.leadsContacted,
        followUpLeads: m.followUpLeads,
        followUpsCompleted,
        convertedLeads: m.convertedLeads,
        notConvertedLeads: m.notConvertedLeads,
        pendingLeads,
        conversionRate,
        estimatedDealValue: m.estimatedDealValue,
        convertedDealValue: m.convertedDealValue,
      };
    });

    const summary = employees.reduce(
      (acc, emp) => {
        acc.totalLeadsCreated += emp.totalLeadsCreated;
        acc.leadsContacted += emp.leadsContacted;
        acc.followUpLeads += emp.followUpLeads;
        acc.followUpsCompleted += emp.followUpsCompleted;
        acc.convertedLeads += emp.convertedLeads;
        acc.notConvertedLeads += emp.notConvertedLeads;
        acc.estimatedDealValue += emp.estimatedDealValue;
        acc.convertedDealValue += emp.convertedDealValue;
        return acc;
      },
      {
        totalSalesEmployees: employees.length,
        totalLeadsCreated: 0,
        leadsContacted: 0,
        followUpLeads: 0,
        followUpsCompleted: 0,
        convertedLeads: 0,
        notConvertedLeads: 0,
        estimatedDealValue: 0,
        convertedDealValue: 0,
        overallConversionRate: 0,
      }
    );

    summary.overallConversionRate =
      summary.totalLeadsCreated > 0
        ? Number(((summary.convertedLeads / summary.totalLeadsCreated) * 100).toFixed(1))
        : 0;

    res.json({
      success: true,
      summary,
      employees,
      statusBreakdown: (() => {
        const merged = new Map(LEAD_STATUSES.map((st) => [st, { status: st, count: 0, value: 0 }]));
        for (const s of statusAgg) {
          const key = normalizeStatus(s._id);
          const row = merged.get(key) || { status: key, count: 0, value: 0 };
          row.count += s.count;
          row.value += s.value;
          merged.set(key, row);
        }
        return Array.from(merged.values());
      })(),
      sourceBreakdown: sourceAgg.map((s) => ({ source: s._id || 'Other', count: s.count })),
    });
  } catch (error) {
    console.error('Get sales performance error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching sales performance' });
  }
};

// 17. ADMIN: INDIVIDUAL SALES EMPLOYEE PERFORMANCE REPORT
exports.getSalesEmployeeReport = async (req, res) => {
  try {
    const { employeeId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(employeeId)) {
      return res.status(400).json({ success: false, message: 'Invalid employee ID.' });
    }

    const companyId = await resolveCompanyId(req);
    const employee = await User.findById(employeeId)
      .select('-password -mfaSecret -setupToken -emailOtp')
      .lean();

    if (!employee) {
      return res.status(404).json({ success: false, message: 'Sales employee not found.' });
    }
    if (!isSuperAdminRole(req.user.role) && String(employee.companyId) !== String(req.user.companyId)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const { dateFrom, dateTo, status } = req.query;
    const leadMatch = {
      companyId: employee.companyId,
      assignedTo: employee._id,
      isArchived: false,
      ...REAL_LEADS_ONLY,
    };
    const reportStatus = parseStatusFilter(status);
    if (reportStatus.error) {
      return res.status(400).json({ success: false, message: reportStatus.error });
    }
    if (reportStatus.value) leadMatch.status = reportStatus.value;
    if (dateFrom || dateTo) {
      leadMatch.createdAt = {};
      if (dateFrom) leadMatch.createdAt.$gte = new Date(dateFrom);
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        leadMatch.createdAt.$lte = end;
      }
    }

    const [leads, activities, followUpsCompleted] = await Promise.all([
      SalesLead.find(leadMatch).sort({ updatedAt: -1 }).lean(),
      SalesLeadActivity.find({
        companyId: employee.companyId,
        employeeId: employee._id,
      })
        .sort({ createdAt: -1 })
        .limit(40)
        .populate('leadId', 'leadName companyName status')
        .lean(),
      SalesLeadActivity.countDocuments({
        companyId: employee.companyId,
        employeeId: employee._id,
        $or: [{ type: 'follow_up_completed' }, { type: 'follow_up_note' }, { followUpCompleted: true }],
      }),
    ]);

    const statusCounts = {};
    for (const st of LEAD_STATUSES) statusCounts[st] = 0;
    let leadsContacted = 0;
    let estimatedDealValue = 0;
    let convertedDealValue = 0;

    for (const l of leads) {
      const leadStatus = normalizeStatus(l.status);
      statusCounts[leadStatus] = (statusCounts[leadStatus] || 0) + 1;
      if (leadStatus !== 'New' || l.lastContactedAt) leadsContacted += 1;
      estimatedDealValue += Number(l.estimatedDealValue || 0);
      if (leadStatus === 'Converted') convertedDealValue += Number(l.estimatedDealValue || 0);
    }

    const totalLeads = leads.length;
    const convertedLeads = statusCounts['Converted'] || 0;
    const notConvertedLeads = statusCounts['Not Converted'] || 0;

    res.json({
      success: true,
      employee,
      metrics: {
        totalLeadsCreated: totalLeads,
        leadsContacted,
        followUpLeads: statusCounts['Follow-up'] || 0,
        followUpsCompleted,
        convertedLeads,
        notConvertedLeads,
        pendingLeads: Math.max(0, totalLeads - convertedLeads - notConvertedLeads),
        conversionRate: totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(1)) : 0,
        estimatedDealValue,
        convertedDealValue,
      },
      statusBreakdown: LEAD_STATUSES.map((st) => ({ status: st, count: statusCounts[st] || 0 })),
      leads,
      activities,
    });
  } catch (error) {
    console.error('Get employee report error:', error);
    res.status(500).json({ success: false, message: 'Server error fetching employee report' });
  }
};
