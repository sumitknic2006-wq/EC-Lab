import HardwareTag from '../models/HardwareTag.js';

/**
 * Hardware Tag Service (Phase 7D.2B)
 *
 * Provides operations on HardwareTag records, specifically the atomic
 * compare-and-set SDM counter verification update that prevents replay attacks.
 *
 * Security Invariants:
 * - A counter value is ACCEPTED ONLY when strictly greater than `lastCounter` ($lt: newCounter).
 * - Simultaneous verification attempts with identical counters cannot both succeed due to
 *   MongoDB atomic document-level write locking on the matching condition.
 * - Does not expose internal keys or raw CMACs.
 */

/**
 * Atomically updates a hardware tag's interaction counter using a strict
 * compare-and-set (CAS) condition to prevent replay attacks and race conditions.
 *
 * @param {string|mongoose.Types.ObjectId} tagIdOrUid - HardwareTag _id or tagUid (14-char hex)
 * @param {number} newCounter - Proposed new SDM counter value (integer >= 1)
 * @param {Object} [options={}] - Optional metadata (e.g. verification timestamp)
 * @returns {Promise<{ success: boolean, tag?: Object, reason?: string }>}
 */
export async function atomicUpdateTagCounter(tagIdOrUid, newCounter, options = {}) {
  if (
    typeof newCounter !== 'number' ||
    !Number.isInteger(newCounter) ||
    newCounter < 0 ||
    newCounter > 16777215
  ) {
    return {
      success: false,
      reason: 'INVALID_COUNTER_RANGE',
    };
  }

  // Determine query selector: check if parameter is a 14-char hex tagUid or MongoDB ObjectId
  const isTagUid = typeof tagIdOrUid === 'string' && /^[0-9A-Fa-f]{14}$/.test(tagIdOrUid.trim());
  const baseFilter = isTagUid
    ? { tagUid: tagIdOrUid.trim().toUpperCase() }
    : { _id: tagIdOrUid };

  // First check if the tag exists and is active to provide precise rejection reasons
  const existingTag = await HardwareTag.findOne(baseFilter).lean();
  if (!existingTag) {
    return {
      success: false,
      reason: 'TAG_NOT_FOUND',
    };
  }

  if (!existingTag.isActive) {
    return {
      success: false,
      reason: 'TAG_INACTIVE_OR_REVOKED',
    };
  }

  // Atomic Compare-and-Set:
  // The document is updated ONLY IF lastCounter < newCounter.
  // If another concurrent request with the same counter updated the document first,
  // lastCounter will already be >= newCounter and this query will match 0 documents.
  const atomicFilter = {
    ...baseFilter,
    isActive: true,
    lastCounter: { $lt: newCounter },
  };

  const updateOperation = {
    $set: {
      lastCounter: newCounter,
      lastVerifiedAt: options.verifiedAt || new Date(),
    },
    $inc: {
      totalTaps: 1,
    },
  };

  const updatedTag = await HardwareTag.findOneAndUpdate(atomicFilter, updateOperation, {
    returnDocument: 'after',
  });

  if (!updatedTag) {
    // Tag was not updated because lastCounter was already >= newCounter (Replay Attack)
    return {
      success: false,
      reason: 'COUNTER_NOT_GREATER', // Replay detected or stale counter
      currentCounter: existingTag.lastCounter,
      attemptedCounter: newCounter,
    };
  }

  return {
    success: true,
    tag: updatedTag,
  };
}

/**
 * Retrieves a hardware tag by its 14-character hardware UID.
 *
 * @param {string} tagUid - 14-character hex string
 * @returns {Promise<Object|null>}
 */
export async function getTagByUid(tagUid) {
  if (!tagUid || typeof tagUid !== 'string' || !/^[0-9A-Fa-f]{14}$/.test(tagUid.trim())) {
    return null;
  }

  return HardwareTag.findOne({
    tagUid: tagUid.trim().toUpperCase(),
  });
}

export default {
  atomicUpdateTagCounter,
  getTagByUid,
};
