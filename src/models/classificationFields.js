const mongoose = require('mongoose');

// Fields shared by Contact and Career records for AI classification and admin review.
// `category` (declared here) is the final destination; `originalCategory` never changes.
const CATEGORIES = ['Industries', 'Solutions', 'Case Study', 'Blog', 'Service', 'Career', 'Client', 'Footer', 'Contact', 'Other'];

const classificationFields = () => ({
  originalCategory: { type: String, enum: CATEGORIES },
  originalFormName: String,
  ai: {
    status: { type: String, enum: ['pending', 'done', 'failed'] },
    intent: String,
    confidence: Number,
    reason: String,
    suggestedCategory: String,
    engine: String,
    classifiedAt: Date,
  },
  reviewRequired: { type: Boolean, default: false },
  reviewStatus: { type: String, enum: ['Not Required', 'Pending', 'Reviewed'] },
  categoryCorrectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  categoryCorrectedAt: Date,
});

module.exports = { CATEGORIES, classificationFields };
