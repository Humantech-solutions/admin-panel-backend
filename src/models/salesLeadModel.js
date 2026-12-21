const mongoose = require('mongoose');

const LEAD_STATUSES = [
  'New',
  'Contacted',
  'Interested',
  'Follow-up Required',
  'Proposal Sent',
  'Negotiation',
  'Converted',
  'Not Converted'
];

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
  notes: {
    type: String,
    default: ''
  },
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
salesLeadSchema.statics.LEAD_SOURCES = LEAD_SOURCES;
salesLeadSchema.statics.LEAD_PRIORITIES = LEAD_PRIORITIES;

module.exports = mongoose.model('SalesLead', salesLeadSchema);
