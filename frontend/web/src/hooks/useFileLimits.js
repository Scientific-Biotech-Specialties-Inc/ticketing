import { useEffect, useState } from 'react';
import * as configurationService from '@/services/configurationService';

export const DEFAULT_FILE_LIMITS = {
  maxFileSizeMB: 15,
  maxFileCount: 5,
  allowedFileTypes: ['PDF', 'PNG', 'DOCX', 'DOC', 'JPG', 'JPEG'],
  malwareScanningEnabled: true,
};

const normalizeLimits = (cfg, defaults = DEFAULT_FILE_LIMITS) => {
  const maxFileSizeMB = Number(cfg?.maxFileSizeMB) > 0 ? Number(cfg.maxFileSizeMB) : (defaults.maxFileSizeMB || DEFAULT_FILE_LIMITS.maxFileSizeMB);
  const maxFileCount = Number(cfg?.maxFileCount) > 0 ? Number(cfg.maxFileCount) : (defaults.maxFileCount || DEFAULT_FILE_LIMITS.maxFileCount);
  const fallbackTypes = defaults.allowedFileTypes || DEFAULT_FILE_LIMITS.allowedFileTypes;
  const allowedFileTypes =
    Array.isArray(cfg?.allowedFileTypes) && cfg.allowedFileTypes.length > 0
      ? cfg.allowedFileTypes.map((t) => String(t).replace(/^\./, '').toUpperCase())
      : fallbackTypes;

  return {
    maxFileSizeMB,
    maxFileCount,
    allowedFileTypes,
    // Only an explicit false turns the scan wording off; until the config loads, assume scanning.
    malwareScanningEnabled: cfg?.malwareScanningEnabled === false ? false : true,
    accept: allowedFileTypes.map((t) => `.${t.toLowerCase()}`).join(','),
  };
};

/**
 * Validate selected files against the Super Admin configured file limits
 * (count, extension, per-file size, and combined total size).
 */
export function validateFilesAgainstLimits(newFiles, existingFiles = [], limits = DEFAULT_FILE_LIMITS) {
  const {
    maxFileSizeMB = DEFAULT_FILE_LIMITS.maxFileSizeMB,
    maxFileCount = DEFAULT_FILE_LIMITS.maxFileCount,
    allowedFileTypes = DEFAULT_FILE_LIMITS.allowedFileTypes,
  } = limits || DEFAULT_FILE_LIMITS;

  if (existingFiles.length + newFiles.length > maxFileCount) {
    return `You can attach a maximum of ${maxFileCount} files.`;
  }

  const normalizedTypes = allowedFileTypes.map((t) => String(t).replace(/^\./, '').toUpperCase());
  const maxIndividualBytes = maxFileSizeMB * 1024 * 1024;
  const maxTotalBytes = maxIndividualBytes * maxFileCount;

  let totalBytes = existingFiles.reduce((acc, f) => acc + (f?.size || f?.file_size || 0), 0);

  for (const file of newFiles) {
    const name = String(file?.name || '');
    const hasExt = name.includes('.');
    const ext = hasExt ? name.split('.').pop().toUpperCase() : '';
    if (!hasExt || !normalizedTypes.includes(ext)) {
      return `Invalid file type "${name}". Allowed formats: ${normalizedTypes.join(', ')}.`;
    }

    const size = Number(file?.size || 0);
    if (size > maxIndividualBytes) {
      return `File "${name}" (${(size / (1024 * 1024)).toFixed(2)} MB) exceeds the maximum allowed size of ${maxFileSizeMB} MB per file.`;
    }

    totalBytes += size;
  }

  if (totalBytes > maxTotalBytes) {
    return `Total attachments size exceeds ${maxFileSizeMB * maxFileCount}MB limit (${(totalBytes / (1024 * 1024)).toFixed(2)} MB). Please remove some files.`;
  }

  return null;
}

/**
 * Fetches Super Admin configured file upload limits (size, count, allowed extensions)
 * and provides a ready-to-use `accept` attribute string.
 */
export default function useFileLimits(options = {}) {
  const defaults = {
    ...DEFAULT_FILE_LIMITS,
    ...(options?.defaultAllowedTypes ? { allowedFileTypes: options.defaultAllowedTypes } : {}),
  };
  const [limits, setLimits] = useState(() => normalizeLimits(defaults, defaults));

  useEffect(() => {
    if (typeof configurationService?.getFileLimitsConfig !== 'function') return undefined;
    let active = true;
    configurationService.getFileLimitsConfig()
      .then((cfg) => {
        if (active && cfg) {
          setLimits(normalizeLimits(cfg, defaults));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return limits;
}
