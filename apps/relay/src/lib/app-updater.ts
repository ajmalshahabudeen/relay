import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { Directory, File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';

import { withAppLockSuppressed } from './app-lock';

import { relayDb } from '@/db/database';

const DEFAULT_GITHUB_REPO = 'ajmalshahabudeen/relay';
const LAST_CHECK_KEY = 'relay.update.last_checked_at';
const SKIPPED_TAG_KEY = 'relay.update.skipped_tag';
export const AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const FLAG_ACTIVITY_NEW_TASK = 0x10000000;

export type ReleaseAssetInfo = {
  name: string;
  downloadUrl: string;
  sizeBytes: number;
};

export type AvailableAppUpdate = {
  status: 'update-available';
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string | null;
  releaseUrl: string;
  apkAsset: ReleaseAssetInfo | null;
  sha256Url: string | null;
};

export type UpdateCheckResult =
  | AvailableAppUpdate
  | {
      status: 'up-to-date';
      currentVersion: string;
      latestVersion: string;
      tagName: string;
      releaseUrl: string;
    }
  | {
      status: 'no-releases';
      currentVersion: string;
    }
  | {
      status: 'error';
      currentVersion: string;
      message: string;
    };

type GitHubReleaseAsset = {
  name?: string;
  browser_download_url?: string;
  size?: number;
};

type GitHubReleasePayload = {
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  html_url?: string;
  assets?: GitHubReleaseAsset[];
};

type ParsedSemver = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
};

function getGithubRepo(): string {
  const configured = (Constants.expoConfig?.extra as { githubRepo?: string } | undefined)
    ?.githubRepo;
  if (typeof configured === 'string' && /^[\w.-]+\/[\w.-]+$/.test(configured.trim())) {
    return configured.trim();
  }
  return DEFAULT_GITHUB_REPO;
}

function isTrustedGithubUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'objects.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

export function getCurrentAppVersion(): string {
  if (Platform.OS !== 'web' && Application.nativeApplicationVersion) {
    return Application.nativeApplicationVersion.trim();
  }
  return (Constants.expoConfig?.version ?? '1.0.0').trim();
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Returns > 0 if `a > b`, < 0 if `a < b`, and 0 if equal (per SemVer 2.0.0).
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.replace(/^v/i, '').localeCompare(b.replace(/^v/i, ''), undefined, {
      numeric: true,
    });
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  // Stable release is newer than a prerelease of the same X.Y.Z.
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number(idA) - Number(idB);
      if (diff !== 0) return diff;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (idA !== idB) {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

export async function shouldRunAutoUpdateCheck(): Promise<boolean> {
  const raw = await relayDb.getSetting(LAST_CHECK_KEY);
  const lastMs = raw ? Number(raw) : 0;
  if (!Number.isFinite(lastMs) || lastMs <= 0) return true;
  return Date.now() - lastMs >= AUTO_UPDATE_INTERVAL_MS;
}

export async function getSkippedUpdateTag(): Promise<string | null> {
  return relayDb.getSetting(SKIPPED_TAG_KEY);
}

export async function skipUpdateTag(tagName: string): Promise<void> {
  await relayDb.setSetting(SKIPPED_TAG_KEY, tagName);
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  const currentVersion = getCurrentAppVersion();
  const repo = getGithubRepo();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });

    await relayDb.setSetting(LAST_CHECK_KEY, String(Date.now()));

    if (response.status === 404) {
      return { status: 'no-releases', currentVersion };
    }
    if (!response.ok) {
      return {
        status: 'error',
        currentVersion,
        message: 'Could not reach update service right now.',
      };
    }

    const data = (await response.json()) as GitHubReleasePayload;
    if (data.draft || !data.tag_name) {
      return { status: 'no-releases', currentVersion };
    }

    const tagName = data.tag_name.trim();
    const latestVersion = tagName.replace(/^v/i, '');
    const releaseUrl = isTrustedGithubUrl(data.html_url)
      ? data.html_url
      : `https://github.com/${repo}/releases/tag/${encodeURIComponent(tagName)}`;

    if (compareVersions(latestVersion, currentVersion) <= 0) {
      return {
        status: 'up-to-date',
        currentVersion,
        latestVersion,
        tagName,
        releaseUrl,
      };
    }

    const assets = Array.isArray(data.assets) ? data.assets : [];
    const apk = assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk') &&
        isTrustedGithubUrl(a.browser_download_url)
    );
    const sha = assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk.sha256') &&
        isTrustedGithubUrl(a.browser_download_url)
    );

    return {
      status: 'update-available',
      currentVersion,
      latestVersion,
      tagName,
      releaseName: data.name?.trim() || `Relay ${tagName}`,
      releaseNotes: (data.body ?? '').trim(),
      publishedAt: data.published_at ?? null,
      releaseUrl,
      apkAsset:
        apk && apk.name && apk.browser_download_url
          ? {
              name: apk.name,
              downloadUrl: apk.browser_download_url,
              sizeBytes: typeof apk.size === 'number' ? apk.size : 0,
            }
          : null,
      sha256Url: sha?.browser_download_url ?? null,
    };
  } catch {
    return {
      status: 'error',
      currentVersion,
      message: 'Check your internet connection and try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export type InstallUpdateResult =
  | { ok: true; method: 'installer' | 'browser' }
  | { ok: false; message: string; fallbackUrl: string };

export async function downloadAndInstallUpdate(
  update: AvailableAppUpdate,
  onStatus?: (label: string) => void
): Promise<InstallUpdateResult> {
  const fallbackUrl = update.apkAsset?.downloadUrl || update.releaseUrl;

  if (Platform.OS !== 'android' || !update.apkAsset) {
    try {
      await withAppLockSuppressed(() => Linking.openURL(fallbackUrl));
      return { ok: true, method: 'browser' };
    } catch {
      return {
        ok: false,
        message: 'Could not open the release page.',
        fallbackUrl,
      };
    }
  }

  try {
    onStatus?.('Downloading update…');
    const dir = new Directory(Paths.cache, 'updates');
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const safeName = update.apkAsset.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const targetFile = new File(dir, safeName);
    const downloaded = await File.downloadFileAsync(
      update.apkAsset.downloadUrl,
      targetFile,
      { idempotent: true }
    );

    if (
      update.apkAsset.sizeBytes > 0 &&
      downloaded.size > 0 &&
      downloaded.size !== update.apkAsset.sizeBytes
    ) {
      try {
        downloaded.delete();
      } catch {
        // Ignore cleanup failure.
      }
      return {
        ok: false,
        message: 'Download was incomplete. Try again or download in your browser.',
        fallbackUrl,
      };
    }

    onStatus?.('Opening installer…');
    await withAppLockSuppressed(() =>
      IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: downloaded.contentUri,
        type: 'application/vnd.android.package-archive',
        flags: FLAG_GRANT_READ_URI_PERMISSION | FLAG_ACTIVITY_NEW_TASK,
      })
    );
    return { ok: true, method: 'installer' };
  } catch {
    return {
      ok: false,
      message:
        'Android could not launch the installer directly. Allow installs from Relay or download in your browser.',
      fallbackUrl,
    };
  }
}
