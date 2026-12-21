const mongoose = require('mongoose');

// Five-stage pipeline. Converted / Not Converted are terminal (closed) statuses.
const LEAD_STATUSES = [
  'New',
  'Contacted',
  'Follow-up',
  'Converted',
  'Not Converted'
];

const TERMINAL_STATUSES = ['Converted', 'Not Converted'];
const OPEN_STATUSES = LEAD_STATUSES.filter((s) => !TERMINAL_STATUSES.includes(s));

// Legacy (pre five-stage) status -> new status. Used by the startup migration
// and to defensively normalise any value that still carries an old label.
const LEGACY_STATUS_MAP = {
  'Interested': 'Contacted',
  'Follow-up Required': 'Follow-up',
  'Proposal Sent': 'Follow-up',
  'Negotiation': 'Follow-up'
};

function normalizeLeadStatus(status) {
  if (LEAD_STATUSES.includes(status)) return status;
  return LEGACY_STATUS_MAP[status] || status;
}

const LEAD_SOURCES = [
  'Sales Sourced',
  'Website',
  'LinkedIn',
  'Referral',
  'Cold Calling',
  'Other'
];

const LEAD_PRIORITIES = ['Low', 'Medium', 'High'];

const salesLeadSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  assignedTo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  // Basic Information
  leadName: {
    type: String,
    required: true,
    trim: true
  },
  contactPersonName: {
    type: String,
    trim: true,
    default: ''
  },
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  phone: {
    type: String,
    trim: true,
    default: ''
  },
  normalizedPhone: {
    type: String,
    trim: true,
    default: ''
  },
  companyName: {
    type: String,
    trim: true,
    default: ''
  },
  location: {
    type: String,
    trim: true,
    default: ''
  },
  website: {
    type: String,
    trim: true,
    default: ''
  },
  // Business Information
  serviceInterestedIn: {
    type: String,
    trim: true,
    default: ''
  },
  leadSource: {
    type: String,
    enum: LEAD_SOURCES,
    default: 'Sales Sourced'
  },
  industry: {
    type: String,
    trim: true,
    default: ''
  },
  estimatedDealValue: {
    type: Number,
    default: 0,
    min: 0
  },
  priority: {
    type: String,
    enum: LEAD_PRIORITIES,
    default: 'Medium'
  },
  description: {
    type: String,
    trim: true,
    default: ''
  },
  // Sales Information
  status: {
    type: String,
    enum: LEAD_STATUSES,
    default: 'New'
  },
  nextFollowUpDate: {
    type: Date,
    default: null
  },
  lastContactedAt: {
    type: Date,
    default: null
  },
  convertedAt: {
    type: Date,
    default: null
  },
  closedAt: {
    type: Date,
    default: null
  },
  notes: {
    type: String,
    default: ''
  },
  // Duplicate approval workflow (separate from the 5-stage pipeline status).
  // 'pending'  = saved via "Continue" on a duplicate warning, waiting for Admin
  // 'approved' = Admin accepted it as a real separate lead
  // 'rejected' = Admin rejected it (Duplicate Rejected); kept for history
  duplicateStatus: {
    type: String,
    enum: ['none', 'pending', 'approved', 'rejected', 'superseded'],
    default: 'none',
    index: true
  },
  // Why this lead is inactive (rejected duplicate, or replaced by an approved duplicate). Shown to the user.
  inactiveReason: {
    type: String,
    default: ''
  },
  duplicateOfLeadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesLead',
    default: null
  },
  duplicateApprovalHistory: [{
    action: { type: String, enum: ['submitted', 'approved', 'rejected'], required: true },
    byUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    byName: { type: String, default: '' },
    comment: { type: String, default: '' },
    at: { type: Date, default: Date.now }
  }],
  // Duplicate & Merge Tracking
  isArchived: {
    type: Boolean,
    default: false
  },
  mergedInto: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesLead',
    default: null
  },
  mergedFromIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesLead'
  }]
}, { timestamps: true });

salesLeadSchema.index({ companyId: 1, assignedTo: 1, isArchived: 1, createdAt: -1 });
salesLeadSchema.index({ companyId: 1, email: 1, isArchived: 1 });
salesLeadSchema.index({ companyId: 1, normalizedPhone: 1, isArchived: 1 });
salesLeadSchema.index({ companyId: 1, status: 1, isArchived: 1 });

salesLeadSchema.statics.LEAD_STATUSES = LEAD_STATUSES;
salesLeadSchema.statics.TERMINAL_STATUSES = TERMINAL_STATUSES;
salesLeadSchema.statics.OPEN_STATUSES = OPEN_STATUSES;
salesLeadSchema.statics.LEGACY_STATUS_MAP = LEGACY_STATUS_MAP;
salesLeadSchema.statics.normalizeLeadStatus = normalizeLeadStatus;
salesLeadSchema.statics.LEAD_SOURCES = LEAD_SOURCES;
salesLeadSchema.statics.LEAD_PRIORITIES = LEAD_PRIORITIES;

module.exports = mongoose.model('SalesLead', salesLeadSchema);
