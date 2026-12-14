import crypto from 'crypto';
import mongoose from 'mongoose';
import Project from '../models/Project.js';
import User from '../models/User.js';
import {
  toPublicProjectDTO,
  toPublicProjectListDTO,
  toStudentProjectDTO,
  toReviewProjectDTO,
  toReviewProjectListDTO,
} from '../utils/projectDTO.js';
import { validateFlowchartImageUrl } from '../utils/flowchartUrlValidator.js';

/**
 * Controller for retrieving public, approved academic projects.
 * Enforces strict security boundaries:
 * 1. Only documents with status === 'approved' are accessible.
 * 2. All responses are filtered through toPublicProjectDTO allowlist.
 * 3. Never serializes raw Mongoose documents.
 */

/**
 * GET /api/v1/projects
 * Retrieves a paginated list of approved public projects with optional filtering.
 */
export const getPublicProjects = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    // Validate and sanitize pagination parameters
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    // Security Gate: strictly query approved projects only
    const query = { status: 'approved' };

    // Optional category filter
    if (req.query.category && typeof req.query.category === 'string') {
      query.category = req.query.category.trim();
    }

    // Optional department filter
    if (req.query.department && typeof req.query.department === 'string') {
      query.department = req.query.department.trim();
    }

    // Optional academic year filter
    if (req.query.academicYear && typeof req.query.academicYear === 'string') {
      query.academicYear = req.query.academicYear.trim();
    }

    // Optional text search across title, summary, and tags (max 100 chars)
    if (req.query.search && typeof req.query.search === 'string') {
      const searchTerm = req.query.search.trim().slice(0, 100);
      if (searchTerm) {
        const searchRegex = new RegExp(
          searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          'i'
        );
        query.$or = [
          { title: searchRegex },
          { summary: searchRegex },
          { tags: searchRegex },
        ];
      }
    }

    const [total, projects] = await Promise.all([
      Project.countDocuments(query),
      Project.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;
    const publicProjects = toPublicProjectListDTO(projects);

    return res.status(200).json({
      status: 'success',
      data: {
        projects: publicProjects,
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
 * GET /api/v1/projects/:slug
 * Retrieves a single approved public project by its unique slug.
 * Returns 404 if the project is missing, not approved, or invalid.
 */
export const getPublicProjectBySlug = async (req, res, next) => {
  try {
    const { slug } = req.params;

    if (!slug || typeof slug !== 'string') {
      return res.status(400).json({
        status: 'fail',
        message: 'Project slug is required',
      });
    }

    const normalizedSlug = slug.toLowerCase().trim();

    // Security Gate: strictly query approved projects only
    const project = await Project.findOne({
      slug: normalizedSlug,
      status: 'approved',
    }).lean();

    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    const publicProject = toPublicProjectDTO(project);

    if (!publicProject) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    return res.status(200).json({
      status: 'success',
      data: {
        project: publicProject,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Allowed project categories matching schema enum
 */
const ALLOWED_CATEGORIES = [
  'Embedded Systems',
  'IoT & Smart Systems',
  'VLSI & Microelectronics',
  'Robotics & Automation',
  'Communication & Signal Processing',
  'Edge AI & Computer Vision',
  'Power Electronics & Renewable Energy',
  'Other',
];

/**
 * Validates whether a given string is a valid HTTP or HTTPS URL.
 */
function isValidHttpUrl(str) {
  if (!str || typeof str !== 'string') return false;
  try {
    const parsed = new URL(str.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Generates a clean URL slug from a project title.
 */
function generateSafeSlug(title) {
  const base = String(title || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
  return base || 'project';
}

/**
 * Generates a standard immutable laboratory QR hardware identifier.
 */
function generateQrIdentifier(academicYear) {
  const yearMatch = String(academicYear || '2026').match(/\d{4}/);
  const yearPrefix = yearMatch ? yearMatch[0] : '2026';
  return `ECLAB-${yearPrefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

/**
 * POST /api/v1/projects
 * Authenticated student endpoint to submit a new academic project for faculty review.
 * Enforces strict validation and mandatory security invariants:
 * - Submitter identity is derived exclusively from req.user._id (session).
 * - Initial status is unconditionally set to 'submitted' (students cannot approve).
 * - Review fields (reviewedBy, reviewedAt, reviewFeedback) are strictly null.
 * - Private files and NFC tag writing URLs are initialized safely as empty/null.
 */
export const submitProject = async (req, res, next) => {
  try {
    const {
      title,
      summary,
      abstract,
      academicYear,
      semester,
      laboratory,
      category,
      department,
      tags,
      publicDemoVideoUrl,
      flowchartImageUrl,
      sourceCodeRepository,
      teamMembers,
      facultyGuides,
    } = req.body;

    // 1. Validate Title
    if (!title || typeof title !== 'string' || title.trim().length < 3 || title.trim().length > 200) {
      return res.status(400).json({
        status: 'fail',
        message: 'Project title is required and must be between 3 and 200 characters',
      });
    }

    // 2. Validate Summary
    if (!summary || typeof summary !== 'string' || summary.trim().length < 10 || summary.trim().length > 1000) {
      return res.status(400).json({
        status: 'fail',
        message: 'Project summary is required and must be between 10 and 1,000 characters',
      });
    }

    // 3. Validate Abstract
    if (!abstract || typeof abstract !== 'string' || abstract.trim().length < 20 || abstract.trim().length > 10000) {
      return res.status(400).json({
        status: 'fail',
        message: 'Project abstract is required and must be between 20 and 10,000 characters',
      });
    }

    // 4. Validate Academic Year
    const academicYearRegex = /^\d{4}-\d{4}$/;
    if (!academicYear || typeof academicYear !== 'string' || !academicYearRegex.test(academicYear.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Academic year is required and must follow YYYY-YYYY format (e.g. 2025-2026)',
      });
    }

    // 5. Validate Semester
    const semNum = Number(semester);
    if (!Number.isInteger(semNum) || semNum < 1 || semNum > 8) {
      return res.status(400).json({
        status: 'fail',
        message: 'Semester is required and must be an integer between 1 and 8',
      });
    }

    // 6. Validate Laboratory
    if (!laboratory || typeof laboratory !== 'string' || laboratory.trim().length < 2 || laboratory.trim().length > 150) {
      return res.status(400).json({
        status: 'fail',
        message: 'Laboratory name is required (2-150 characters)',
      });
    }

    // 7. Validate Category
    if (!category || typeof category !== 'string' || !ALLOWED_CATEGORIES.includes(category.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: `Category must be one of: ${ALLOWED_CATEGORIES.join(', ')}`,
      });
    }

    // 8. Department defaults safely
    const dept = typeof department === 'string' && department.trim()
      ? department.trim().slice(0, 100)
      : (req.user?.department || 'Electronics & Communication Engineering');

    // 9. Sanitize Tags
    let sanitizedTags = [];
    if (Array.isArray(tags)) {
      sanitizedTags = tags
        .filter((t) => typeof t === 'string' && t.trim())
        .slice(0, 20)
        .map((t) => t.trim().toLowerCase().slice(0, 40));
    }

    // 10. Optional URLs
    if (publicDemoVideoUrl && !isValidHttpUrl(publicDemoVideoUrl)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Public demo video URL must be a valid HTTP or HTTPS URL',
      });
    }

    let sanitizedFlowchartUrl = null;
    if (flowchartImageUrl) {
      const flowchartCheck = validateFlowchartImageUrl(flowchartImageUrl);
      if (!flowchartCheck.valid) {
        return res.status(400).json({
          status: 'fail',
          message: flowchartCheck.error,
        });
      }
      sanitizedFlowchartUrl = flowchartCheck.normalizedUrl;
    }

    // 11. Source Code Repository
    let sanitizedRepo = {
      url: null,
      isPrivate: true,
      accessNotes: null,
    };
    if (sourceCodeRepository && typeof sourceCodeRepository === 'object') {
      if (sourceCodeRepository.url) {
        if (!isValidHttpUrl(sourceCodeRepository.url)) {
          return res.status(400).json({
            status: 'fail',
            message: 'Source code repository URL must be a valid HTTP or HTTPS URL',
          });
        }
        sanitizedRepo.url = sourceCodeRepository.url.trim();
      }
      sanitizedRepo.isPrivate = sourceCodeRepository.isPrivate !== false;
      if (sourceCodeRepository.accessNotes && typeof sourceCodeRepository.accessNotes === 'string') {
        sanitizedRepo.accessNotes = sourceCodeRepository.accessNotes.trim().slice(0, 500);
      }
    }

    // 12. Team Members
    let sanitizedTeamMembers = [];
    if (Array.isArray(teamMembers)) {
      for (const member of teamMembers.slice(0, 10)) {
        if (!member || typeof member !== 'object') continue;
        if (!member.name || typeof member.name !== 'string' || !member.name.trim()) {
          return res.status(400).json({
            status: 'fail',
            message: 'Each team member must specify a valid name',
          });
        }
        if (!member.rollNumber || typeof member.rollNumber !== 'string' || !member.rollNumber.trim()) {
          return res.status(400).json({
            status: 'fail',
            message: 'Each team member must specify a valid roll number',
          });
        }
        sanitizedTeamMembers.push({
          name: member.name.trim().slice(0, 100),
          rollNumber: member.rollNumber.trim().toUpperCase().slice(0, 50),
          contribution: typeof member.contribution === 'string' ? member.contribution.trim().slice(0, 250) : null,
        });
      }
    }

    // 13. Faculty Guides (Strictly 1-5 verified, active role: 'faculty' User ObjectIds)
    if (!Array.isArray(facultyGuides) || facultyGuides.length < 1 || facultyGuides.length > 5) {
      return res.status(400).json({
        status: 'fail',
        message: 'Between 1 and 5 verified faculty guides are required',
      });
    }

    const requestedFacultyIds = [];
    const seenFacultyIds = new Set();

    for (const guide of facultyGuides) {
      if (!guide || typeof guide !== 'object') {
        return res.status(400).json({
          status: 'fail',
          message: 'Each faculty guide entry must be an object containing a valid faculty ID',
        });
      }

      const rawFacultyId = guide.faculty;
      const cleanFacultyId =
        typeof rawFacultyId === 'string'
          ? rawFacultyId.trim()
          : rawFacultyId instanceof mongoose.Types.ObjectId
          ? String(rawFacultyId)
          : '';

      if (!/^[a-fA-F0-9]{24}$/.test(cleanFacultyId) || !mongoose.isValidObjectId(cleanFacultyId)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Each faculty guide must reference a valid Faculty User ObjectId',
        });
      }

      if (seenFacultyIds.has(cleanFacultyId)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Duplicate faculty guide assignments are not permitted',
        });
      }

      if (cleanFacultyId === String(req.user._id)) {
        return res.status(400).json({
          status: 'fail',
          message: 'Submitting users cannot assign themselves as a faculty guide',
        });
      }

      seenFacultyIds.add(cleanFacultyId);
      requestedFacultyIds.push(cleanFacultyId);
    }

    const verifiedFacultyUsers = await User.find({
      _id: { $in: requestedFacultyIds },
      role: 'faculty',
      isActive: true,
    })
      .select('_id name department designation')
      .lean();

    if (verifiedFacultyUsers.length !== requestedFacultyIds.length) {
      return res.status(400).json({
        status: 'fail',
        message: 'All assigned faculty guides must reference active, verified Faculty accounts',
      });
    }

    const facultyById = new Map(verifiedFacultyUsers.map((u) => [String(u._id), u]));

    // Derive guide identity exclusively from verified User documents (ignore client strings)
    const sanitizedFacultyGuides = requestedFacultyIds.map((facId) => {
      const facUser = facultyById.get(facId);
      return {
        faculty: facUser._id,
        name: facUser.name,
        designation: facUser.designation || null,
        department: facUser.department || 'Electronics & Communication Engineering',
      };
    });

    // 14. Generate unique slug with collision avoidance
    const baseSlug = generateSafeSlug(title);
    let slug = baseSlug;
    let collision = await Project.findOne({ slug });
    if (collision) {
      slug = `${baseSlug}-${crypto.randomBytes(3).toString('hex')}`;
    }

    // 15. Generate unique QR Code Identifier
    let qrCodeIdentifier = generateQrIdentifier(academicYear);
    while (await Project.findOne({ qrCodeIdentifier })) {
      qrCodeIdentifier = generateQrIdentifier(academicYear);
    }

    // 16. Create project document enforcing strict server-side security invariants
    const newProject = await Project.create({
      title: title.trim(),
      slug,
      academicYear: academicYear.trim(),
      semester: semNum,
      department: dept,
      laboratory: laboratory.trim(),
      qrCodeIdentifier,
      summary: summary.trim(),
      abstract: abstract.trim(),
      category: category.trim(),
      tags: sanitizedTags,
      publicDemoVideoUrl: publicDemoVideoUrl && isValidHttpUrl(publicDemoVideoUrl) ? publicDemoVideoUrl.trim() : null,
      flowchartImageUrl: sanitizedFlowchartUrl,
      sourceCodeRepository: sanitizedRepo,
      teamMembers: sanitizedTeamMembers,
      facultyGuides: sanitizedFacultyGuides,
      // Security Invariants:
      submittedBy: req.user._id,
      status: 'submitted',
      reviewedBy: null,
      reviewedAt: null,
      reviewFeedback: null,
      privateFiles: [],
      nfcTagUrl: null,
      qrCodeAssetUrl: null,
    });

    return res.status(201).json({
      status: 'success',
      message: 'Project submitted successfully for faculty review',
      data: {
        project: toStudentProjectDTO(newProject),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/projects/my-submissions
 * Authenticated endpoint for a logged-in student to retrieve their own submitted projects.
 * Returns both pending and reviewed submissions for the authenticated user only.
 */
export const getMySubmissions = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    // Strict tenant isolation: only retrieve projects submitted by the authenticated user
    const query = { submittedBy: req.user._id };

    const [total, projects] = await Promise.all([
      Project.countDocuments(query),
      Project.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;
    const studentSubmissions = projects.map(toStudentProjectDTO);

    return res.status(200).json({
      status: 'success',
      data: {
        submissions: studentSubmissions,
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
 * GET /api/v1/projects/review-queue
 * Retrieves a paginated list of project submissions for faculty and admin reviewers.
 * - Accessible exclusively to authenticated users with role 'faculty' or 'admin'.
 * - Admin has global oversight across all departments and submissions.
 * - Faculty access is scoped to submissions where they are assigned as guide.
 * - Prevents self-review (submitting user cannot review their own project).
 * - Supports pagination ('page', 'limit' up to 50).
 * - Supports status filter ('submitted', 'under_review', 'approved', 'rejected', or 'all'; defaults to ['submitted', 'under_review']).
 * - Supports department filter.
 */
export const getReviewQueue = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    const filterConditions = [];

    // Security Gate 1: Strict Self-Review Exclusion
    // Reviewers can never review submissions where they are the owner
    filterConditions.push({ submittedBy: { $ne: req.user._id } });

    // Security Gate 2: Role-based Authorization Boundaries
    if (req.user.role === 'admin') {
      // Admins enjoy global institutional queue oversight
    } else if (req.user.role === 'faculty') {
      // Faculty can only view submissions where they are strictly assigned by verified ObjectId
      filterConditions.push({ 'facultyGuides.faculty': req.user._id });
    } else {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: insufficient permissions',
      });
    }

    // 3. Status filter
    const allowedReviewStatuses = ['submitted', 'under_review', 'approved', 'rejected'];
    if (req.query.status && typeof req.query.status === 'string') {
      const statusParam = req.query.status.trim().toLowerCase();
      if (statusParam === 'all') {
        filterConditions.push({ status: { $in: allowedReviewStatuses } });
      } else if (allowedReviewStatuses.includes(statusParam)) {
        filterConditions.push({ status: statusParam });
      } else {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid status filter. Allowed values: ${allowedReviewStatuses.join(', ')}, or 'all'`,
        });
      }
    } else {
      // Default to active review items requiring attention
      filterConditions.push({ status: { $in: ['submitted', 'under_review'] } });
    }

    // 4. Department filter
    if (req.query.department && typeof req.query.department === 'string') {
      filterConditions.push({ department: req.query.department.trim() });
    }

    const query = filterConditions.length === 1 ? filterConditions[0] : { $and: filterConditions };

    const [total, projects] = await Promise.all([
      Project.countDocuments(query),
      Project.find(query)
        .populate('submittedBy', 'name email rollNumber department')
        .populate('reviewedBy', 'name email role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;
    const reviewProjects = toReviewProjectListDTO(projects);

    return res.status(200).json({
      status: 'success',
      data: {
        projects: reviewProjects,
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
 * PATCH /api/v1/projects/:id/review
 * Authenticated faculty/admin endpoint to advance or finalize project review workflow.
 *
 * Enforces strict security and workflow invariants:
 * - Requires active session authentication and faculty or admin role.
 * - Requires Synchronizer CSRF Token verification (verifyCsrf).
 * - Enforces valid review state transitions:
 *     submitted -> under_review
 *     under_review -> approved
 *     under_review -> rejected
 * - Prevents invalid transitions and duplicate decisions on finalized states (approved/rejected).
 * - Prevents project owners from reviewing their own submissions (self-review defense).
 * - Faculty reviewers may only review projects where they are assigned as guide.
 * - Rejection requires meaningful review feedback (minimum 10 characters).
 * - Reviewer attribution (reviewedBy, reviewedAt) is derived strictly from server session.
 * - Concurrency control: Atomic findOneAndUpdate with status guard prevents race conditions.
 */
export const reviewProject = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid project ID',
      });
    }

    const project = await Project.findById(id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    // 1. Self-review prohibition: Project owners cannot review their own submissions
    if (String(project.submittedBy) === String(req.user._id)) {
      return res.status(403).json({
        status: 'fail',
        message: 'Project owners are forbidden from reviewing their own submissions',
      });
    }

    // 2. Role-based review authorization boundary
    if (req.user.role === 'admin') {
      // Global administrator review authority
    } else if (req.user.role === 'faculty') {
      const facultyId = String(req.user._id);

      const isAssignedGuide =
        Array.isArray(project.facultyGuides) &&
        project.facultyGuides.some((guide) => {
          const guideFacultyId = guide.faculty ? String(guide.faculty._id || guide.faculty) : null;
          return Boolean(guideFacultyId && guideFacultyId === facultyId);
        });

      if (!isAssignedGuide) {
        return res.status(403).json({
          status: 'fail',
          message: 'Access denied: You are not authorized to review this project. Only assigned faculty guides or administrators can review.',
        });
      }
    } else {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: insufficient permissions',
      });
    }

    // 3. Target decision / action parsing
    const rawAction = req.body.status || req.body.action;
    if (!rawAction || typeof rawAction !== 'string') {
      return res.status(400).json({
        status: 'fail',
        message: "A valid review decision is required ('under_review', 'approved', or 'rejected')",
      });
    }

    const targetStatus = rawAction.trim().toLowerCase();
    const validTargetStatuses = ['under_review', 'approved', 'rejected'];
    if (!validTargetStatuses.includes(targetStatus)) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid review status '${targetStatus}'. Valid target statuses: ${validTargetStatuses.join(', ')}`,
      });
    }

    const currentStatus = project.status;

    // 4. Duplicate decision prevention
    if (currentStatus === targetStatus) {
      return res.status(400).json({
        status: 'fail',
        message: `Project is already in '${currentStatus}' status`,
      });
    }

    // 5. Finalized decision immutability
    if (currentStatus === 'approved' || currentStatus === 'rejected') {
      return res.status(400).json({
        status: 'fail',
        message: `Cannot modify project with finalized decision (current status: '${currentStatus}')`,
      });
    }

    // 6. Strict state transition pipeline:
    // submitted -> under_review
    // under_review -> approved | rejected
    const allowedTransitions = {
      submitted: ['under_review'],
      under_review: ['approved', 'rejected'],
    };

    const permitted = allowedTransitions[currentStatus];
    if (!permitted || !permitted.includes(targetStatus)) {
      return res.status(400).json({
        status: 'fail',
        message: `Invalid state transition from '${currentStatus}' to '${targetStatus}'. Allowed transitions: submitted -> under_review, under_review -> approved, under_review -> rejected.`,
      });
    }

    // 7. Mandatory constructive review feedback on rejection
    const { reviewFeedback } = req.body;
    if (targetStatus === 'rejected') {
      if (!reviewFeedback || typeof reviewFeedback !== 'string' || reviewFeedback.trim().length < 10) {
        return res.status(400).json({
          status: 'fail',
          message: 'Meaningful review feedback is required when rejecting a project (minimum 10 characters)',
        });
      }
    }

    // 8. Build update fields enforcing server-side authority invariants
    const now = new Date();
    const updateFields = {
      status: targetStatus,
      reviewedBy: req.user._id,
      reviewedAt: now,
    };

    if (targetStatus === 'rejected') {
      updateFields.reviewFeedback = reviewFeedback.trim();
    } else if (reviewFeedback && typeof reviewFeedback === 'string') {
      updateFields.reviewFeedback = reviewFeedback.trim();
    }

    // 9. Concurrency Strategy: Atomic conditional update with current status check
    const updatedProject = await Project.findOneAndUpdate(
      {
        _id: id,
        status: currentStatus, // Concurrency guard: guarantees status has not mutated concurrently
      },
      {
        $set: updateFields,
      },
      {
        returnDocument: 'after',
        runValidators: true,
      }
    )
      .populate('submittedBy', 'name email rollNumber department')
      .populate('reviewedBy', 'name email role');

    if (!updatedProject) {
      return res.status(409).json({
        status: 'fail',
        message: 'Conflict: The project was concurrently modified by another review action. Please refresh the queue.',
      });
    }

    return res.status(200).json({
      status: 'success',
      message: `Project successfully transitioned to '${targetStatus}'`,
      data: {
        project: toReviewProjectDTO(updatedProject),
      },
    });
  } catch (error) {
    next(error);
  }
};


