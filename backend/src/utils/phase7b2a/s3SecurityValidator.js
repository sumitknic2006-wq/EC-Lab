import {
  GetObjectLockConfigurationCommand,
  GetBucketVersioningCommand,
  GetBucketLifecycleConfigurationCommand,
} from '@aws-sdk/client-s3';

/**
 * Phase 7B.2A: Strict S3 Security & Lifecycle Configuration Validator
 *
 * Requirements:
 * - Bucket Versioning: Must NOT be Enabled.
 * - Object Lock: Must NOT be enabled. Accepts ONLY exact ObjectLockConfigurationNotFoundError with HTTP 404.
 * - S3 Lifecycle Configuration:
 *   - Strict SDK $metadata whitelist.
 *   - Dense array checks (zero holes, no attached non-index properties).
 *   - Unique non-empty string Rule IDs.
 *   - Status must be 'Enabled'.
 *   - Prefix must strictly target 'projects/'.
 *   - Overlapping/parent prefixes ('', '/', 'p', 'pr', 'pro', 'proj', 'projects') strictly rejected.
 *   - Exactly 1 or 2 complementary rules covering Expiration (1 day) and AbortIncompleteMultipartUpload (1 day).
 *   - Unsupported actions (Transitions, NoncurrentVersionExpiration) strictly rejected.
 */

export function assertSdkMetadata(metadata) {
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    (Object.getPrototypeOf(metadata) !== Object.prototype && Object.getPrototypeOf(metadata) !== null)
  ) {
    throw new Error('E_INVALID_METADATA: $metadata must be an ordinary plain object');
  }

  const allowedKeys = new Set([
    'httpStatusCode',
    'requestId',
    'extendedRequestId',
    'cfId',
    'attempts',
    'totalRetryDelay',
  ]);

  for (const key of Object.getOwnPropertyNames(metadata)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`E_UNKNOWN_METADATA_KEY: Disallowed metadata key "${key}"`);
    }
  }

  if (metadata.httpStatusCode !== 200) {
    throw new Error(`E_INVALID_HTTP_STATUS: Expected 200, got ${metadata.httpStatusCode}`);
  }
}

export function assertStrictArray(arr, name) {
  if (!Array.isArray(arr)) {
    throw new Error(`E_NOT_AN_ARRAY: ${name} must be an Array`);
  }
  const len = arr.length;
  for (let i = 0; i < len; i++) {
    const desc = Object.getOwnPropertyDescriptor(arr, i.toString());
    if (!desc || !desc.enumerable) {
      throw new Error(`E_SPARSE_ARRAY: ${name} must not contain sparse holes`);
    }
  }
  const ownKeys = Object.getOwnPropertyNames(arr).filter((k) => k !== 'length');
  if (ownKeys.length !== len) {
    throw new Error(`E_ARRAY_PROPERTIES: ${name} must not contain attached non-index properties`);
  }
}

async function executeS3Op(s3Client, method, CommandClass, params) {
  if (typeof s3Client[method] === 'function') {
    return await s3Client[method](params);
  }
  if (typeof s3Client.send === 'function') {
    return await s3Client.send(new CommandClass(params));
  }
  throw new TypeError(`E_UNSUPPORTED_CLIENT: S3 client must implement .${method}() or .send()`);
}

export async function verifyS3BucketSecurityStrict(s3Client, bucketName) {
  if (!s3Client || typeof s3Client !== 'object') {
    throw new TypeError('E_UNSUPPORTED_CLIENT: s3Client must be an object');
  }

  const isCommandBased = typeof s3Client.send === 'function';
  const isCompleteAggregated =
    typeof s3Client.getObjectLockConfiguration === 'function' &&
    typeof s3Client.getBucketVersioning === 'function' &&
    typeof s3Client.getBucketLifecycleConfiguration === 'function';

  if (!isCommandBased && !isCompleteAggregated) {
    throw new TypeError(
      'E_UNSUPPORTED_CLIENT: S3 client must implement .send() or all three aggregated methods (getObjectLockConfiguration, getBucketVersioning, getBucketLifecycleConfiguration)'
    );
  }

  if (!bucketName || typeof bucketName !== 'string') {
    throw new Error('E_INVALID_BUCKET_NAME: bucketName must be a non-empty string');
  }

  // Reject production bucket
  if (bucketName === 'ec-lab-production-bucket' || bucketName.includes('production')) {
    throw new Error(`E_PRODUCTION_BUCKET_PROHIBITED: Cannot target production bucket "${bucketName}" for tests`);
  }

  // 1. S3 Object Lock Validation: Any HTTP 200 response means Object Lock exists/enabled
  let objectLockResponseReceived = false;
  try {
    await executeS3Op(
      s3Client,
      'getObjectLockConfiguration',
      GetObjectLockConfigurationCommand,
      { Bucket: bucketName }
    );
    objectLockResponseReceived = true;
  } catch (err) {
    const isExactName =
      err.name === 'ObjectLockConfigurationNotFoundError' ||
      err.Code === 'ObjectLockConfigurationNotFoundError';
    const isWrongStatus = Boolean(err.$metadata && err.$metadata.httpStatusCode !== 404);
    const isExactAbsence = isExactName && !isWrongStatus;

    if (!isExactAbsence) {
      throw new Error(`E_UNEXPECTED_OBJECT_LOCK_RESPONSE: Expected ObjectLockConfigurationNotFoundError, got "${err.name || err.Code}"`);
    }
  }

  if (objectLockResponseReceived) {
    throw new Error('E_OBJECT_LOCK_ENABLED: Phase 7B bucket must NOT have Object Lock enabled or configured');
  }

  // 2. S3 Versioning Validation: Bucket must be completely unversioned (Status undefined)
  const versioning = await executeS3Op(
    s3Client,
    'getBucketVersioning',
    GetBucketVersioningCommand,
    { Bucket: bucketName }
  );
  if (typeof versioning !== 'object' || versioning === null) {
    throw new Error('E_MALFORMED_VERSIONING_RESPONSE: Versioning response must be an object');
  }
  if (versioning.Status !== undefined) {
    throw new Error(
      `E_VERSIONING_NOT_UNVERSIONED: Phase 7B bucket must be never-versioned. Found status: "${versioning.Status}"`
    );
  }

  // 3. S3 Lifecycle Configuration Validation
  const lifecycle = await executeS3Op(
    s3Client,
    'getBucketLifecycleConfiguration',
    GetBucketLifecycleConfigurationCommand,
    { Bucket: bucketName }
  );
  if (!lifecycle || !lifecycle.Rules) {
    throw new Error('E_MISSING_LIFECYCLE_RULES: Lifecycle configuration has no Rules');
  }
  if (lifecycle.$metadata) {
    assertSdkMetadata(lifecycle.$metadata);
  }

  assertStrictArray(lifecycle.Rules, 'lifecycle.Rules');

  if (lifecycle.Rules.length < 1 || lifecycle.Rules.length > 2) {
    throw new Error(`E_INVALID_RULE_COUNT: Expected 1 or 2 rules, got ${lifecycle.Rules.length}`);
  }

  const seenIds = new Set();
  let hasExpiration = false;
  let hasAbortMultipart = false;

  for (const rule of lifecycle.Rules) {
    if (
      typeof rule !== 'object' ||
      rule === null ||
      (Object.getPrototypeOf(rule) !== Object.prototype && Object.getPrototypeOf(rule) !== null)
    ) {
      throw new Error('E_INVALID_RULE_OBJECT: Rule must be a plain object');
    }

    if (typeof rule.ID !== 'string' || rule.ID.trim().length === 0) {
      throw new Error('E_INVALID_RULE_ID: Rule ID must be a non-empty string');
    }
    if (seenIds.has(rule.ID)) {
      throw new Error(`E_DUPLICATE_RULE_ID: Duplicate ID "${rule.ID}" detected`);
    }
    seenIds.add(rule.ID);

    if (rule.Status !== 'Enabled') {
      throw new Error(`E_RULE_NOT_ENABLED: Rule "${rule.ID}" must have Status "Enabled"`);
    }

    // Prefix & Filter Verification
    let prefix = null;
    if (rule.Filter !== undefined) {
      if (rule.Prefix !== undefined) {
        throw new Error(`E_AMBIGUOUS_FILTER: Rule "${rule.ID}" specifies both Filter and Prefix`);
      }
      if (typeof rule.Filter !== 'object' || rule.Filter === null) {
        throw new Error(`E_MALFORMED_FILTER: Rule "${rule.ID}" has invalid Filter`);
      }
      const filterKeys = Object.keys(rule.Filter);
      if (filterKeys.length !== 1 || filterKeys[0] !== 'Prefix') {
        throw new Error(`E_UNSUPPORTED_FILTER: Rule "${rule.ID}" Filter must contain ONLY Prefix`);
      }
      prefix = rule.Filter.Prefix;
    } else if (rule.Prefix !== undefined) {
      prefix = rule.Prefix;
    } else {
      throw new Error(`E_WHOLE_BUCKET_RULE: Rule "${rule.ID}" has no Prefix or Filter (targets whole bucket)`);
    }

    if (typeof prefix !== 'string') {
      throw new Error(`E_INVALID_PREFIX_TYPE: Rule "${rule.ID}" prefix must be a string`);
    }

    if (prefix === '' || prefix === '/') {
      throw new Error(`E_WHOLE_BUCKET_RULE: Rule "${rule.ID}" prefix "${prefix}" targets entire bucket`);
    }

    const overlappingPrefixes = ['p', 'pr', 'pro', 'proj', 'project', 'projects'];
    if (overlappingPrefixes.includes(prefix) || !prefix.startsWith('projects/')) {
      throw new Error(`E_ILLEGAL_PREFIX_SCOPE: Rule "${rule.ID}" targets "${prefix}", must strictly target "projects/"`);
    }

    // Validate Expiration Action (Days must be 1)
    if (rule.Expiration !== undefined) {
      if (typeof rule.Expiration !== 'object' || rule.Expiration === null) {
        throw new Error(`E_MALFORMED_EXPIRATION: Rule "${rule.ID}" Expiration is malformed`);
      }
      if (rule.Expiration.Days !== 1) {
        throw new Error(`E_INVALID_EXPIRATION_DAYS: Expected 1 day expiration, got ${rule.Expiration.Days}`);
      }
      if (hasExpiration) {
        throw new Error(`E_DUPLICATE_LIFECYCLE_ACTION: Duplicate Expiration action detected in rule "${rule.ID}"`);
      }
      hasExpiration = true;
    }

    // Validate AbortIncompleteMultipartUpload Action (DaysAfterInitiation must be 1)
    if (rule.AbortIncompleteMultipartUpload !== undefined) {
      if (typeof rule.AbortIncompleteMultipartUpload !== 'object' || rule.AbortIncompleteMultipartUpload === null) {
        throw new Error(`E_MALFORMED_ABORT: Rule "${rule.ID}" AbortIncompleteMultipartUpload is malformed`);
      }
      if (rule.AbortIncompleteMultipartUpload.DaysAfterInitiation !== 1) {
        throw new Error(
          `E_INVALID_ABORT_DAYS: Expected 1 day multipart abort, got ${rule.AbortIncompleteMultipartUpload.DaysAfterInitiation}`
        );
      }
      if (hasAbortMultipart) {
        throw new Error(
          `E_DUPLICATE_LIFECYCLE_ACTION: Duplicate AbortIncompleteMultipartUpload action detected in rule "${rule.ID}"`
        );
      }
      hasAbortMultipart = true;
    }

    // Reject unsupported actions
    if (rule.Transitions || rule.NoncurrentVersionTransitions || rule.NoncurrentVersionExpiration) {
      throw new Error(`E_UNSUPPORTED_ACTION: Rule "${rule.ID}" contains disallowed lifecycle actions`);
    }
  }

  if (!hasExpiration || !hasAbortMultipart) {
    throw new Error('E_INCOMPLETE_LIFECYCLE: Lifecycle policy must contain BOTH Expiration and AbortMultipart rules');
  }

  return { verified: true, bucketName, rulesCount: lifecycle.Rules.length };
}
