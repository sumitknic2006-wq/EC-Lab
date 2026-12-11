import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { toAdminFacultyDTO } from '../utils/userDTO.js';

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const FACULTY_ID_REGEX = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;
const BCRYPT_ROUNDS = 12;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function validatePasswordComplexity(password) {
  if (!password || typeof password !== 'string') {
    return 'Initial password is required';
  }
  if (password.length < 8 || password.length > 128) {
    return 'Password must be between 8 and 128 characters';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one uppercase letter, one lowercase letter, and one number';
  }
  return null;
}

/**
 * POST /api/v1/admin/faculty
 * Admin-only endpoint to provision an institutional Faculty account.
 * Enforces role: 'faculty', isActive: true, bcrypt cost 12, unique normalized email and facultyId.
 */
export const createFaculty = async (req, res, next) => {
  try {
    const body = req.body || {};

    // Never allow client role escalation or overriding server-assigned role
    if (body.role !== undefined && String(body.role).trim().toLowerCase() !== 'faculty') {
      return res.status(400).json({
        status: 'fail',
        message: 'Role cannot be customized via Faculty provisioning; role is strictly faculty',
      });
    }

    const { name, email, facultyId, department, designation, password } = body;

    if (!name || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
      return res.status(400).json({
        status: 'fail',
        message: 'Faculty name is required and must be between 2 and 100 characters',
      });
    }

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim().toLowerCase())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Please provide a valid institutional email address',
      });
    }

    if (!facultyId || typeof facultyId !== 'string') {
      return res.status(400).json({
        status: 'fail',
        message: 'Faculty ID is required',
      });
    }

    const cleanFacultyId = facultyId.trim().toUpperCase();
    if (!FACULTY_ID_REGEX.test(cleanFacultyId)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Faculty ID must be 3-40 characters using letters, numbers, hyphens, or underscores',
      });
    }

    if (
      !department ||
      typeof department !== 'string' ||
      department.trim().length < 2 ||
      department.trim().length > 120
    ) {
      return res.status(400).json({
        status: 'fail',
        message: 'Department is required and must be between 2 and 120 characters',
      });
    }

    if (
      !designation ||
      typeof designation !== 'string' ||
      designation.trim().length < 2 ||
      designation.trim().length > 100
    ) {
      return res.status(400).json({
        status: 'fail',
        message: 'Academic designation is required and must be between 2 and 100 characters',
      });
    }

    const passwordError = validatePasswordComplexity(password);
    if (passwordError) {
      return res.status(400).json({
        status: 'fail',
        message: passwordError,
      });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanDepartment = department.trim();
    const cleanDesignation = designation.trim();

    const [existingByEmail, existingByFacultyId] = await Promise.all([
      User.findOne({ email: cleanEmail }).select('_id').lean(),
      User.findOne({ facultyId: cleanFacultyId }).select('_id').lean(),
    ]);

    if (existingByEmail) {
      return res.status(409).json({
        status: 'fail',
        message: 'An account with this email already exists',
      });
    }

    if (existingByFacultyId) {
      return res.status(409).json({
        status: 'fail',
        message: 'An account with this Faculty ID already exists',
      });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    // Strictly enforce faculty role and active defaults regardless of any extra payload fields
    const facultyUser = await User.create({
      name: cleanName,
      email: cleanEmail,
      facultyId: cleanFacultyId,
      department: cleanDepartment,
      designation: cleanDesignation,
      passwordHash,
      role: 'faculty',
      isActive: true,
      isEmailVerified: false,
    });

    return res.status(201).json({
      status: 'success',
      message: 'Faculty account provisioned successfully',
      data: {
        faculty: toAdminFacultyDTO(facultyUser),
      },
    });
  } catch (error) {
    if (error?.code === 11000) {
      if (error.keyPattern?.facultyId || error.message?.includes('facultyId')) {
        return res.status(409).json({
          status: 'fail',
          message: 'An account with this Faculty ID already exists',
        });
      }
      if (error.keyPattern?.email || error.message?.includes('email')) {
        return res.status(409).json({
          status: 'fail',
          message: 'An account with this email already exists',
        });
      }
      return res.status(409).json({
        status: 'fail',
        message: 'Faculty credentials conflict with an existing account',
      });
    }

    if (error?.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({
        status: 'fail',
        message: messages.join(', '),
      });
    }

    next(error);
  }
};

/**
 * GET /api/v1/admin/faculty
 * Admin-only listing of active and inactive Faculty accounts with filtering and pagination.
 */
export const listFaculty = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    const query = { role: 'faculty' };

    // Optional active/inactive status filter
    const rawStatus =
      req.query.status !== undefined ? req.query.status : req.query.isActive;
    if (rawStatus !== undefined && typeof rawStatus === 'string' && rawStatus.trim() !== '') {
      const normalized = rawStatus.trim().toLowerCase();
      if (normalized === 'active' || normalized === 'true') {
        query.isActive = true;
      } else if (normalized === 'inactive' || normalized === 'false') {
        query.isActive = false;
      } else if (normalized !== 'all') {
        return res.status(400).json({
          status: 'fail',
          message: "Invalid status filter. Allowed values: 'active', 'inactive', or 'all'",
        });
      }
    }

    if (req.query.department && typeof req.query.department === 'string' && req.query.department.trim()) {
      query.department = req.query.department.trim().slice(0, 120);
    }

    if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim()) {
      const searchTerm = req.query.search.trim().slice(0, 100);
      const regex = new RegExp(escapeRegex(searchTerm), 'i');
      query.$or = [
        { name: regex },
        { email: regex },
        { facultyId: regex },
        { department: regex },
        { designation: regex },
      ];
    }

    const [total, facultyDocs] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .select('-passwordHash')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      status: 'success',
      data: {
        faculty: facultyDocs.map(toAdminFacultyDTO),
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/admin/faculty/:id
 * Admin-only partial update of Faculty details and activation status.
 * Strictly forbids role/password/self modifications and non-faculty targets.
 */
export const updateFaculty = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid faculty user ID',
      });
    }

    if (String(id) === String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'Administrators cannot modify their own account through Faculty management',
      });
    }

    const body = req.body || {};

    if (body.role !== undefined) {
      return res.status(403).json({
        status: 'fail',
        message: 'Role modification is prohibited on Faculty management endpoints',
      });
    }

    if (body.password !== undefined || body.passwordHash !== undefined) {
      return res.status(400).json({
        status: 'fail',
        message: 'Password updates are not permitted through this endpoint',
      });
    }

    if (body.email !== undefined || body.rollNumber !== undefined || body.isEmailVerified !== undefined) {
      return res.status(400).json({
        status: 'fail',
        message: 'Only name, facultyId, department, designation, and isActive can be updated',
      });
    }

    const targetUser = await User.findById(id).select('-passwordHash').lean();
    if (!targetUser) {
      return res.status(404).json({
        status: 'fail',
        message: 'Faculty account not found',
      });
    }

    if (targetUser.role !== 'faculty') {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: Target account is not a Faculty account',
      });
    }

    const updates = {};

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length < 2 || body.name.trim().length > 100) {
        return res.status(400).json({
          status: 'fail',
          message: 'Faculty name must be between 2 and 100 characters',
        });
      }
      updates.name = body.name.trim();
    }

    if (body.facultyId !== undefined) {
      if (typeof body.facultyId !== 'string') {
        return res.status(400).json({
          status: 'fail',
          message: 'Invalid Faculty ID',
        });
      }
      const cleanFacultyId = body.facultyId.trim().toUpperCase();
      if (!FACULTY_ID_REGEX.test(cleanFacultyId)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Faculty ID must be 3-40 characters using letters, numbers, hyphens, or underscores',
        });
      }
      if (cleanFacultyId !== targetUser.facultyId) {
        const duplicate = await User.findOne({
          facultyId: cleanFacultyId,
          _id: { $ne: id },
        })
          .select('_id')
          .lean();
        if (duplicate) {
          return res.status(409).json({
            status: 'fail',
            message: 'An account with this Faculty ID already exists',
          });
        }
      }
      updates.facultyId = cleanFacultyId;
    }

    if (body.department !== undefined) {
      if (
        typeof body.department !== 'string' ||
        body.department.trim().length < 2 ||
        body.department.trim().length > 120
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'Department must be between 2 and 120 characters',
        });
      }
      updates.department = body.department.trim();
    }

    if (body.designation !== undefined) {
      if (
        typeof body.designation !== 'string' ||
        body.designation.trim().length < 2 ||
        body.designation.trim().length > 100
      ) {
        return res.status(400).json({
          status: 'fail',
          message: 'Academic designation must be between 2 and 100 characters',
        });
      }
      updates.designation = body.designation.trim();
    }

    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') {
        return res.status(400).json({
          status: 'fail',
          message: 'isActive must be a boolean value',
        });
      }
      updates.isActive = body.isActive;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        status: 'fail',
        message: 'At least one updatable field (name, facultyId, department, designation, isActive) is required',
      });
    }

    const updatedFaculty = await User.findOneAndUpdate(
      { _id: id, role: 'faculty' },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    ).select('-passwordHash');

    if (!updatedFaculty) {
      return res.status(404).json({
        status: 'fail',
        message: 'Faculty account not found',
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Faculty account updated successfully',
      data: {
        faculty: toAdminFacultyDTO(updatedFaculty),
      },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        status: 'fail',
        message: 'An account with this Faculty ID already exists',
      });
    }

    if (error?.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({
        status: 'fail',
        message: messages.join(', '),
      });
    }

    next(error);
  }
};

export default {
  createFaculty,
  listFaculty,
  updateFaculty,
};
