const mongoose = require('mongoose');

const crmLeadSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  company: {
    type: String,
    required: true,
    trim: true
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
  source: {
    type: String,
    default: 'SahajCRM Product Landing Page'
  },
  status: {
    type: String,
    enum: ['New', 'Contacted', 'Qualified', 'Closed'],
    default: 'New'
  },
  notes: {
    type: String,
    default: ''
  }
}, { timestamps: true });

crmLeadSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CrmLead', crmLeadSchema);
