const SalesLead = require('../models/salesLeadModel');
const SalesLeadActivity = require('../models/salesLeadActivityModel');

/**
 * One-time (idempotent) migration to the five-stage lead workflow.
 *
 *   Interested         -> Contacted
 *   Follow-up Required -> Follow-up
 *   Proposal Sent      -> Follow-up
 *   Negotiation        -> Follow-up
 *
 * - Only touches the `status` field (updatedAt is preserved).
 * - Existing activity history / notes are never edited or removed.
 * - One audit activity is appended per migrated lead so the change is traceable.
 * - Safe to run on every start-up: once no legacy values remain it does nothing.
 */
async function migrateLeadStatuses() {
  const map = SalesLead.LEGACY_STATUS_MAP;
  let migrated = 0;

  for (const [legacy, next] of Object.entries(map)) {
    const leads = await SalesLead.find({ status: legacy }).select('_id companyId assignedTo').lean();
    if (leads.length === 0) continue;

    const ids = leads.map((l) => l._id);
    await SalesLead.updateMany(
      { _id: { $in: ids }, status: legacy },
      { $set: { status: next } },
      { timestamps: false }
    );

    await SalesLeadActivity.insertMany(
      leads.map((l) => ({
        companyId: l.companyId,
        leadId: l._id,
        employeeId: l.assignedTo,
        employeeName: 'System Migration',
        type: 'status_change',
        title: `Status migrated from ${legacy} to ${next}`,
        description: `Pipeline simplified to five stages. Status "${legacy}" is now "${next}".`,
        previousStatus: legacy,
        newStatus: next,
        metadata: { migration: 'five-stage-pipeline' },
      }))
    );

    migrated += leads.length;
  }

  // Older leads stored leadSource "Manual", which is no longer in the enum and makes
  // every lead.save() fail validation (HTTP 500). Map it to "Sales Sourced".
  const fixedSources = await SalesLead.updateMany(
    { leadSource: 'Manual' },
    { $set: { leadSource: 'Sales Sourced' } },
    { timestamps: false }
  );
  if (fixedSources.modifiedCount > 0) {
    console.log(`✅ Lead source cleanup: ${fixedSources.modifiedCount} lead(s) 'Manual' -> 'Sales Sourced'.`);
  }

  if (migrated > 0) {
    console.log(`✅ Lead status migration: ${migrated} lead(s) moved to the five-stage pipeline.`);
  }
  return migrated;
}

module.exports = { migrateLeadStatuses };
