/**
 * EC LAB - Public User DTO Utility
 * Transforms internal User documents into safe public representations.
 * Explicitly excludes passwordHash, internal fields, and sensitive metadata.
 */

/**
 * Transforms a User document or object into a safe public DTO.
 * @param {Object} user - Mongoose document or plain object
 * @returns {Object|null}
 */
export function toPublicUserDTO(user) {
  if (!user) {
    return null;
  }

  const doc = typeof user.toObject === 'function' ? user.toObject() : user;

  return {
    id: String(doc._id || doc.id),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    department: doc.department,
    designation: doc.designation || null,
    rollNumber: doc.rollNumber || null,
    facultyId: doc.facultyId || null,
    isEmailVerified: Boolean(doc.isEmailVerified),
    createdAt: doc.createdAt,
  };
}

/**
 * Transforms a Faculty User document into an Admin-management DTO.
 * Explicitly excludes passwordHash and unrelated student fields.
 * @param {Object} user
 * @returns {Object|null}
 */
export function toAdminFacultyDTO(user) {
  if (!user) {
    return null;
  }

  const doc = typeof user.toObject === 'function' ? user.toObject() : user;

  return {
    id: String(doc._id || doc.id),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    facultyId: doc.facultyId || null,
    department: doc.department,
    designation: doc.designation || null,
    isActive: doc.isActive !== false,
    isEmailVerified: Boolean(doc.isEmailVerified),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Transforms an active Faculty User document into a minimal authenticated directory entry.
 * Excludes email, passwordHash, tokens, and unnecessary PII.
 * @param {Object} user
 * @returns {Object|null}
 */
export function toFacultyDirectoryDTO(user) {
  if (!user) {
    return null;
  }

  const doc = typeof user.toObject === 'function' ? user.toObject() : user;

  return {
    _id: String(doc._id || doc.id),
    name: doc.name,
    facultyId: doc.facultyId || null,
    department: doc.department,
    designation: doc.designation || null,
  };
}

export default {
  toPublicUserDTO,
  toAdminFacultyDTO,
  toFacultyDirectoryDTO,
};
