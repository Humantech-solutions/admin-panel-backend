const mongoose = require('mongoose');

const salesLeadActivitySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true
  },
  leadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesLead',
    required: true,
    index: true
  },
  employeeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  employeeName: {
    type: String,
    trim: true,
    default: ''
  },
  type: {
    type: String,
    enum: [
      'lead_created',
      'status_change',
      'lead_reopened',
      'duplicate_submitted',
      'duplicate_approved',
      'duplicate_rejected',
      'follow_up_note',
      'follow_up_scheduled',
      'follow_up_completed',
      'lead_updated',
      'ownership_changed',
      'ownership_requested',
      'lead_merged'
    ],
    required: true
  },
  title: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    default: ''
  },
  previousStatus: {
    type: String,
    default: null
  },
  newStatus: {
    type: String,
    default: null
  },
  followUpDate: {
    type: Date,
    default: null
  },
  followUpCompleted: {
    type: Boolean,
    default: false
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  }
}, { timestamps: true });

salesLeadActivitySchema.index({ leadId: 1, createdAt: -1 });
salesLeadActivitySchema.index({ companyId: 1, employeeId: 1, createdAt: -1 });
salesLeadActivitySchema.index({ companyId: 1, type: 1, createdAt: -1 });

module.exports = mongoose.model('SalesLeadActivity', salesLeadActivitySchema);
