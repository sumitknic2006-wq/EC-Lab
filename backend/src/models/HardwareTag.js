import mongoose from 'mongoose';

/**
 * HardwareTag Mongoose Model (Phase 7D.2B)
 *
 * Represents an NXP NTAG 424 DNA cryptographic hardware tag registered
 * against an approved EC LAB academic project.
 *
 * Security Invariants:
 * - Plaintext AES keys are NEVER stored in this model or database.
 * - Raw dynamic URLs or transient CMAC values are NOT persisted.
 * - Hardware UID alone does NOT prove authenticity; cryptographic CMAC
 *   verification against derived session keys is always required.
 * - Hardware tags can only be registered or managed by authenticated faculty
 *   or administrators (never via student self-service).
 */

const hardwareTagSchema = new mongoose.Schema(
  {
    // Unique internal reference identifier (e.g., ECLAB-TAG-2026-B8D24C19)
    tagIdentifier: {
      type: String,
      required: [true, 'Tag internal identifier is required'],
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
      match: [
        /^[A-Z0-9_-]{5,64}$/,
        'Tag identifier must be between 5 and 64 alphanumeric characters, hyphens, or underscores',
      ],
    },

    // Reference to the academic project this physical hardware tag is bound to
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: [true, 'Associated project reference is required'],
      index: true,
    },

    // Physical Hardware UID (7-byte hex string, 14 characters)
    tagUid: {
      type: String,
      required: [true, 'Hardware tag UID is required'],
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
      match: [
        /^[0-9A-F]{14}$/,
        'Hardware tag UID must be a valid 14-character (7-byte) hexadecimal string',
      ],
    },

    // Supported hardware chip generation
    tagType: {
      type: String,
      enum: {
        values: ['NTAG_424_DNA', 'NTAG_424_DNA_TAGTAMPER'],
        message: '{VALUE} is not a supported hardware tag type',
      },
      default: 'NTAG_424_DNA',
    },

    // Key diversification version (for key rotation lifecycle tracking)
    keyDiversificationVersion: {
      type: Number,
      required: true,
      default: 1,
      min: [1, 'Key diversification version must be at least 1'],
    },

    // Last successfully verified SDM interaction counter (Monotonically increasing)
    // Used for atomic compare-and-set replay detection
    lastCounter: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'SDM interaction counter cannot be negative'],
    },

    // Total count of accepted, authenticated physical taps
    totalTaps: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Total accepted tap count cannot be negative'],
    },

    // Timestamp of last accepted cryptographic verification
    lastVerifiedAt: {
      type: Date,
      default: null,
    },

    // Lifecycle status:
    // REGISTERED -> PENDING_PROGRAMMING -> PROGRAMMING_VERIFICATION_PENDING -> ACTIVE -> REVOKED
    status: {
      type: String,
      enum: {
        values: [
          'REGISTERED',
          'PENDING_PROGRAMMING',
          'PROGRAMMING_VERIFICATION_PENDING',
          'ACTIVE',
          'REVOKED',
        ],
        message: '{VALUE} is not a valid hardware tag status',
      },
      default: 'REGISTERED',
      index: true,
    },

    // Administrative state (must be strictly false until physical programming is verified and activated)
    isActive: {
      type: Boolean,
      default: false,
      index: true,
    },

    // Server-side key preparation and provisioning initiation timestamp
    serverPreparedAt: {
      type: Date,
      default: null,
    },

    // Physical Hardware Programming Confirmation (null until physical programming ceremony)
    programmedAt: {
      type: Date,
      default: null,
    },

    programmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // Physical programming evidence & verification metadata (zero secret key material)
    // Structured strictly by the trusted server-side hardware adapter
    programmingEvidence: {
      verifiedByAdapter: {
        type: Boolean,
        default: false,
      },
      adapterType: {
        type: String,
        trim: true,
        maxlength: [64, 'Adapter type cannot exceed 64 characters'],
        default: null,
      },
      readerName: {
        type: String,
        trim: true,
        maxlength: [64, 'Reader identifier cannot exceed 64 characters'],
        default: null,
      },
      readerId: {
        type: String,
        trim: true,
        maxlength: [64, 'Reader identifier cannot exceed 64 characters'],
        default: null,
      },
      hardwareUid: {
        type: String,
        trim: true,
        uppercase: true,
        default: null,
      },
      chipUidVerified: {
        type: String,
        trim: true,
        uppercase: true,
        default: null,
      },
      readbackStatus: {
        type: String,
        enum: {
          values: ['UNVERIFIED', 'VERIFIED_SUCCESS', 'READBACK_FAILED', 'COMMUNICATION_ERROR'],
          message: '{VALUE} is not a valid readback status',
        },
        default: 'UNVERIFIED',
      },
      ceremonyId: {
        type: String,
        trim: true,
        maxlength: [64, 'Ceremony identifier cannot exceed 64 characters'],
        default: null,
      },
      ceremonyTimestamp: {
        type: Date,
        default: null,
      },
      auditDigest: {
        type: String,
        trim: true,
        maxlength: [128, 'Audit digest cannot exceed 128 characters'],
        default: null,
      },
      attestationHash: {
        type: String,
        trim: true,
        maxlength: [128, 'Attestation hash cannot exceed 128 characters'],
        default: null,
      },
      readbackVerified: {
        type: Boolean,
        default: false,
      },
    },

    // Activation lifecycle (null until explicit post-verification activation)
    activatedAt: {
      type: Date,
      default: null,
    },

    activatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // Revocation lifecycle
    revokedAt: {
      type: Date,
      default: null,
    },

    revokedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    revocationReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Revocation reason cannot exceed 500 characters'],
      default: null,
    },

    // Physical provisioning completion timestamp (null until physical programming confirmed)
    provisionedAt: {
      type: Date,
      default: null,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Provisioning user reference is required'],
      index: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Compound indexes for fast lookup and scoping
hardwareTagSchema.index({ project: 1, isActive: 1 });
hardwareTagSchema.index({ tagUid: 1, isActive: 1 });
hardwareTagSchema.index({ project: 1, status: 1 });
hardwareTagSchema.index({ tagUid: 1, status: 1 });

const HardwareTag =
  mongoose.models.HardwareTag || mongoose.model('HardwareTag', hardwareTagSchema);

export default HardwareTag;
