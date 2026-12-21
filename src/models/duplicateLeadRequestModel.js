const mongoose = require('mongoose');

const duplicateLeadRequestSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true
  },
  existingLeadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesLead',
    required: true,
    index: true
  },
  currentOwnerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  requestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  submittedData: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  reason: {
    type: String,
    trim: true,
    default: ''
  },
  requestType: {
    type: String,
    enum: ['ownership_request', 'duplicate_review'],
    default: 'ownership_request'
  },
  status: {
    type: String,
    enum: ['pending', 'retained', 'merged', 'reassigned', 'rejected'],
    default: 'pending',
    index: true
  },
  adminNotes: {
    type: String,
    trim: true,
    default: ''
  },
  resolvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  resolvedAt: {
    type: Date,
    default: null
  }
}, { timestamps: true });

duplicateLeadRequestSchema.index({ companyId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('DuplicateLeadRequest', duplicateLeadRequestSchema);
