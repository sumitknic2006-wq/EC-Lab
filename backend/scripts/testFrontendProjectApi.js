/**
 * EC LAB - Phase 6 Frontend Project API Integration Test Suite
 * Validates the frontend api.js helper functions:
 * - submitProject(payload)
 * - getMySubmissions(params)
 * - getReviewQueue(params)
 * - reviewProject(projectId, decision)
 *
 * Verifies argument validation, URL serialization, in-memory CSRF attachment,
 * credentials: 'include', and error mapping adhering to frontend conventions.
 */

import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import User from '../src/models/User.js';
import Project from '../src/models/Project.js';

const API_BASE_URL = 'http://localhost:5001';

/**
 * BrowserSessionSimulator mirroring frontend/src/services/api.js behavior:
 * - In-memory CSRF token lifecycle
 * - credentials: 'include' via cookie map
 * - Automatic x-csrf-token attachment on mutating methods (POST, PATCH)
 */
class BrowserSessionSimulator {
  constructor(clientId) {
    this.cookies = new Map();
    this.clientId = clientId || `frontend_sim_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.inMemoryCsrfToken = null;
  }

  setCsrfToken(token) {
    this.inMemoryCsrfToken = typeof token === 'string' && token.trim() ? token.trim() : null;
  }

  getCsrfToken() {
    return this.inMemoryCsrfToken;
  }

  storeCookies(response) {
    let rawCookies = [];
    if (typeof response.headers.getSetCookie === 'function') {
      rawCookies = response.headers.getSetCookie();
    } else {
      const single = response.headers.get('set-cookie');
      if (single) rawCookies = [single];
    }

    for (const cookieStr of rawCookies) {
      const parts = cookieStr.split(';')[0].split('=');
      if (parts.length >= 2) {
        const name = parts[0].trim();
        const value = parts.slice(1).join('=').trim();
        if (value === '' || cookieStr.toLowerCase().includes('max-age=0')) {
          this.cookies.delete(name);
        } else {
          this.cookies.set(name, value);
        }
      }
    }
  }

  async apiRequest(endpoint, options = {}) {
    const url = `${API_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    const method = (options.method || 'GET').toUpperCase();
    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

    const defaultHeaders = {
      'Content-Type': 'application/json',
      'x-test-client-id': this.clientId,
    };

    if (isMutating && this.inMemoryCsrfToken) {
      defaultHeaders['x-csrf-token'] = this.inMemoryCsrfToken;
    }

    const cookieHeader = Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    if (cookieHeader) {
      defaultHeaders['Cookie'] = cookieHeader;
    }

    let response;
    try {
      response = await fetch(url, {
        method,
        ...options,
        headers: {
          ...defaultHeaders,
          ...options.headers,
        },
      });
    } catch (fetchErr) {
      const networkError = new Error('Unable to connect to EC LAB server.');
      networkError.isNetworkError = true;
      networkError.originalError = fetchErr;
      throw networkError;
    }

    this.storeCookies(response);

    const data = await response.json().catch(() => ({}));

    if (data?.data?.csrfToken) {
      this.setCsrfToken(data.data.csrfToken);
    }

    if (!response.ok) {
      const error = new Error(data.message || `Request failed with status ${response.status}`);
      error.status = response.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  async fetchCsrfToken() {
    const data = await this.apiRequest('/api/v1/auth/csrf-token', { method: 'GET' });
    if (data?.data?.csrfToken) {
      this.setCsrfToken(data.data.csrfToken);
      return data.data.csrfToken;
    }
    return null;
  }

  async login(email, password) {
    await this.fetchCsrfToken();
    return this.apiRequest('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  // --- Mirroring api.js methods ---

  submitProject(payload) {
    if (!payload || typeof payload !== 'object') {
      const error = new Error('Project submission payload is required');
      error.status = 400;
      return Promise.reject(error);
    }

    return this.apiRequest('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  getMySubmissions(params = {}) {
    const { page, limit, signal } = params;
    const searchParams = new URLSearchParams();

    if (page) searchParams.append('page', String(page));
    if (limit) searchParams.append('limit', String(limit));

    const queryString = searchParams.toString();
    const endpoint = `/api/v1/projects/my-submissions${queryString ? `?${queryString}` : ''}`;

    return this.apiRequest(endpoint, { signal });
  }

  getReviewQueue(params = {}) {
    const { page, limit, status, department, signal } = params;
    const searchParams = new URLSearchParams();

    if (page) searchParams.append('page', String(page));
    if (limit) searchParams.append('limit', String(limit));
    if (status && typeof status === 'string' && status.trim()) {
      searchParams.append('status', status.trim().toLowerCase());
    }
    if (department && typeof department === 'string' && department.trim()) {
      searchParams.append('department', department.trim());
    }

    const queryString = searchParams.toString();
    const endpoint = `/api/v1/projects/review-queue${queryString ? `?${queryString}` : ''}`;

    return this.apiRequest(endpoint, { signal });
  }

  reviewProject(projectId, decision) {
    if (!projectId || typeof projectId !== 'string' || !projectId.trim()) {
      const error = new Error('Project ID is required');
      error.status = 400;
      return Promise.reject(error);
    }
    if (!decision || (typeof decision !== 'object' && typeof decision !== 'string')) {
      const error = new Error('Review decision is required');
      error.status = 400;
      return Promise.reject(error);
    }

    const payload = typeof decision === 'string' ? { status: decision } : decision;
    const encodedId = encodeURIComponent(projectId.trim());
    const endpoint = `/api/v1/projects/${encodedId}/review`;

    return this.apiRequest(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
}

async function runTests() {
  console.log('=== EC LAB Phase 6: Frontend API Service Integration Tests ===\n');

  const createdUserIds = [];
  const createdProjectIds = [];

  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✓ Connected to MongoDB Atlas');

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('SecurePassword123!', salt);

    // Setup Test Users
    const studentUser = await User.create({
      name: 'Frontend Test Student',
      email: `student.fe.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      rollNumber: 'ROLL-FE-001',
    });
    createdUserIds.push(studentUser._id);

    const facultyUser = await User.create({
      name: 'Prof. Frontend Evaluator',
      email: `faculty.fe.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'faculty',
      department: 'Electronics & Communication Engineering',
    });
    createdUserIds.push(facultyUser._id);

    const adminUser = await User.create({
      name: 'Admin Frontend Evaluator',
      email: `admin.fe.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'admin',
      department: 'Administration',
    });
    createdUserIds.push(adminUser._id);

    console.log('✓ Created controlled student, faculty, and admin accounts\n');

    const studentSim = new BrowserSessionSimulator('student-browser');
    await studentSim.login(studentUser.email, 'SecurePassword123!');

    const facultySim = new BrowserSessionSimulator('faculty-browser');
    await facultySim.login(facultyUser.email, 'SecurePassword123!');

    const adminSim = new BrowserSessionSimulator('admin-browser');
    await adminSim.login(adminUser.email, 'SecurePassword123!');

    // -------------------------------------------------------------
    // Test 1: submitProject() Argument Validation & Submission
    // -------------------------------------------------------------
    console.log('Test 1: submitProject() Client Validation & Successful Submission');
    // 1a: Missing payload
    let missingPayloadErr = null;
    try {
      await studentSim.submitProject(null);
    } catch (err) {
      missingPayloadErr = err;
    }
    if (!missingPayloadErr || missingPayloadErr.status !== 400) {
      throw new Error(`Expected 400 for null payload, got: ${missingPayloadErr?.status}`);
    }
    console.log('  ✓ PASS: Client rejects null payload with 400 before dispatch');

    // 1b: Valid submission with automatic CSRF attachment
    const projectPayload = {
      title: 'Real-Time Edge Audio Classifier with DSP Filter',
      summary: 'Low-power audio event classification pipeline operating on an embedded ARM Cortex-M7 with hardware DSP.',
      abstract: 'This project implements acoustic feature extraction with MEL spectrograms on an STM32H7 microcontroller, achieving 94.2% classification accuracy with 18ms latency.',
      academicYear: '2025-2026',
      semester: 7,
      laboratory: 'Embedded Digital Signal Processing Lab',
      category: 'Communication & Signal Processing',
      tags: ['audio', 'dsp', 'arm', 'edge-ai'],
      facultyGuides: [
        { faculty: facultyUser._id.toString(), name: 'Prof. Frontend Evaluator', designation: 'Professor', department: 'Electronics & Communication Engineering' },
      ],
    };

    const submitRes = await studentSim.submitProject(projectPayload);
    if (submitRes.status !== 'success') {
      throw new Error(`Expected status success, got: ${submitRes.status}`);
    }
    const createdProject = submitRes.data.project;
    createdProjectIds.push(createdProject.id);

    if (createdProject.status !== 'submitted') {
      throw new Error(`Expected initial status 'submitted', got: ${createdProject.status}`);
    }
    console.log(`  ✓ PASS: submitProject() succeeded (ID: ${createdProject.id}, status: ${createdProject.status})`);

    // -------------------------------------------------------------
    // Test 2: getMySubmissions() Query Serialization & Retrieval
    // -------------------------------------------------------------
    console.log('\nTest 2: getMySubmissions() Query Serialization & Retrieval');
    const mySubmissionsRes = await studentSim.getMySubmissions({ page: 1, limit: 10 });
    if (mySubmissionsRes.status !== 'success') {
      throw new Error(`Expected status success, got: ${mySubmissionsRes.status}`);
    }
    const myProjects = mySubmissionsRes.data.submissions;
    const foundProject = myProjects.find((p) => p.id === createdProject.id);
    if (!foundProject) {
      throw new Error('Submitted project missing from student my-submissions!');
    }
    if (!mySubmissionsRes.data.pagination) {
      throw new Error('Pagination metadata missing from my-submissions response');
    }
    console.log(`  ✓ PASS: getMySubmissions() retrieved student submission with pagination`);

    // -------------------------------------------------------------
    // Test 3: getReviewQueue() Query Serialization & Role Scoping
    // -------------------------------------------------------------
    console.log('\nTest 3: getReviewQueue() Query Serialization & Scoping');
    // Faculty query with status filter
    const facultyQueueRes = await facultySim.getReviewQueue({ status: 'submitted', page: 1, limit: 10 });
    if (facultyQueueRes.status !== 'success') {
      throw new Error(`Expected success on faculty queue, got: ${facultyQueueRes.status}`);
    }
    const facultyProjects = facultyQueueRes.data.projects;
    const foundInFacultyQueue = facultyProjects.find((p) => p.id === createdProject.id);
    if (!foundInFacultyQueue) {
      throw new Error('Assigned project missing from faculty review queue!');
    }
    console.log('  ✓ PASS: getReviewQueue() retrieved assigned project for faculty reviewer');

    // Admin query with department filter
    const adminQueueRes = await adminSim.getReviewQueue({
      status: 'submitted',
      department: 'Electronics & Communication Engineering',
    });
    if (adminQueueRes.status !== 'success') {
      throw new Error(`Expected success on admin queue, got: ${adminQueueRes.status}`);
    }
    const foundInAdminQueue = adminQueueRes.data.projects.find((p) => p.id === createdProject.id);
    if (!foundInAdminQueue) {
      throw new Error('Project missing from admin review queue with department filter!');
    }
    console.log('  ✓ PASS: getReviewQueue() correctly applied department and status query filters');

    // -------------------------------------------------------------
    // Test 4: reviewProject() Argument Validation & Lifecycle
    // -------------------------------------------------------------
    console.log('\nTest 4: reviewProject() Client Validation & State Transitions');
    // 4a: Missing project ID
    let missingIdErr = null;
    try {
      await facultySim.reviewProject('', { status: 'under_review' });
    } catch (err) {
      missingIdErr = err;
    }
    if (!missingIdErr || missingIdErr.status !== 400) {
      throw new Error('Expected 400 for empty project ID');
    }
    console.log('  ✓ PASS: reviewProject() rejects empty project ID with 400');

    // 4b: Missing decision
    let missingDecisionErr = null;
    try {
      await facultySim.reviewProject(createdProject.id, null);
    } catch (err) {
      missingDecisionErr = err;
    }
    if (!missingDecisionErr || missingDecisionErr.status !== 400) {
      throw new Error('Expected 400 for null review decision');
    }
    console.log('  ✓ PASS: reviewProject() rejects null decision with 400');

    // 4c: Move to 'under_review' (using string shortcut)
    const reviewStep1 = await facultySim.reviewProject(createdProject.id, 'under_review');
    if (reviewStep1.data.project.status !== 'under_review') {
      throw new Error(`Expected status 'under_review', got: ${reviewStep1.data.project.status}`);
    }
    console.log('  ✓ PASS: reviewProject() transitioned project to "under_review" using string decision');

    // 4d: Error handling on rejection without feedback
    let rejectNoFeedbackErr = null;
    try {
      await facultySim.reviewProject(createdProject.id, { status: 'rejected' });
    } catch (err) {
      rejectNoFeedbackErr = err;
    }
    if (!rejectNoFeedbackErr || rejectNoFeedbackErr.status !== 400 || !rejectNoFeedbackErr.message.includes('feedback')) {
      throw new Error('Expected 400 with feedback error message');
    }
    console.log('  ✓ PASS: reviewProject() properly surfaces backend 400 validation error on rejection without feedback');

    // 4e: Approve project (using object payload)
    const reviewStep2 = await facultySim.reviewProject(createdProject.id, {
      status: 'approved',
      reviewFeedback: 'Excellent acoustic feature design. Approved for lab implementation.',
    });
    if (reviewStep2.data.project.status !== 'approved') {
      throw new Error(`Expected status 'approved', got: ${reviewStep2.data.project.status}`);
    }
    console.log('  ✓ PASS: reviewProject() transitioned project to "approved"');

    // -------------------------------------------------------------
    // Cleanup
    // -------------------------------------------------------------
    console.log('\nCleaning up temporary test records...');
    const delProj = await Project.deleteMany({ _id: { $in: createdProjectIds } });
    console.log(`  ✓ Removed ${delProj.deletedCount} temporary project record(s)`);

    const delUsers = await User.deleteMany({ _id: { $in: createdUserIds } });
    console.log(`  ✓ Removed ${delUsers.deletedCount} temporary user record(s)`);

    console.log('\n=== ALL FRONTEND PROJECT API TESTS PASSED SUCCESSFULLY ===');
  } catch (error) {
    console.error('\n❌ Test failure:', error);
    try {
      if (createdProjectIds.length > 0) {
        await Project.deleteMany({ _id: { $in: createdProjectIds } });
      }
      if (createdUserIds.length > 0) {
        await User.deleteMany({ _id: { $in: createdUserIds } });
      }
    } catch {}
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB');
  }
}

runTests();
