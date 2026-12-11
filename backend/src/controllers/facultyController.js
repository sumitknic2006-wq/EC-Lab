import User from '../models/User.js';
import { toFacultyDirectoryDTO } from '../utils/userDTO.js';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * GET /api/v1/faculty/directory
 * Authenticated endpoint returning verified, active Faculty accounts for project guide selection.
 * Strictly returns only minimal non-sensitive fields (_id, name, facultyId, department, designation).
 * Never exposes inactive faculty, email addresses, password hashes, or PII.
 */
export const getFacultyDirectory = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 25;
    const skip = (page - 1) * limit;

    const query = {
      role: 'faculty',
      isActive: true,
    };

    if (req.query.department && typeof req.query.department === 'string' && req.query.department.trim()) {
      query.department = req.query.department.trim().slice(0, 120);
    }

    if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim()) {
      const searchTerm = req.query.search.trim().slice(0, 100);
      const regex = new RegExp(escapeRegex(searchTerm), 'i');
      query.$or = [
        { name: regex },
        { facultyId: regex },
        { department: regex },
        { designation: regex },
      ];
    }

    const [total, facultyDocs] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .select('_id name facultyId department designation')
        .sort({ name: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      status: 'success',
      data: {
        faculty: facultyDocs.map(toFacultyDirectoryDTO),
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

export default {
  getFacultyDirectory,
};
