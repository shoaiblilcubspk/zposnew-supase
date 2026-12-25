import React, { useState } from 'react';
import { Cloud, Upload, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { Card, Button, ToggleSwitch } from '../../../shared/ui';
import { useUsersStore } from '../../../stores';
import {
  getCloudBackupConfig,
  saveCloudBackupConfig,
  uploadDatabaseToCloud,
  CloudBackupConfig,
  CloudBackupFrequency
} from '../../../lib/backup/cloudBackupService';
import { sonner } from '../../../lib/sonner';
import { formatAppDateTime } from '../../../lib/dateUtils';
import { can } from '../../../lib/permissions';

export function CloudBackupCard() {
  const currentUser = useUsersStore(s => s.currentUser);
  const [config, setConfig] = useState<CloudBackupConfig>(getCloudBackupConfig());
  const [isUploading, setIsUploading] = useState(false);
  const [password, setPassword] = useState('');

  // Permission-driven (admin default; overridable per user)
  if (!can(currentUser, 'manage_settings')) {
    return null;
  }

  const handleToggleEnabled = (enabled: boolean) => {
    const updated = saveCloudBackupConfig({ enabled });
    setConfig(updated);
    if (enabled) {
      sonner.success('Cloud auto-backup enabled');
    } else {
      sonner.info('Cloud auto-backup disabled');
    }
  };

  const handleToggleIncludeImages = (includeImages: boolean) => {
    const updated = saveCloudBackupConfig({ includeImages });
    setConfig(updated);
    if (includeImages) {
      sonner.info('Product images will be bundled into cloud backup ZIP');
    } else {
      sonner.info('Cloud backup set to database only (zero media)');
    }
  };

  const handleFrequencyChange = (frequency: CloudBackupFrequency) => {
    const updated = saveCloudBackupConfig({ frequency });
    setConfig(updated);
    sonner.success(`Backup frequency set to ${frequency}`);
  };

  const handleBackupNow = async () => {
    if (password && password.length < 4) {
      sonner.error('Backup password must be at least 4 characters.');
      return;
    }
    setIsUploading(true);
    sonner.loading('Generating encrypted database snapshot and uploading to Supabase bucket...');
    try {
      const res = await uploadDatabaseToCloud(password || undefined);
      const nextConfig = getCloudBackupConfig();
      setConfig(nextConfig);
      sonner.dismissAll();

      if (res.success) {
        sonner.success(`Cloud backup uploaded! (${((res.sizeBytes || 0) / 1024).toFixed(1)} KB)`);
      } else {
        sonner.error(res.error || 'Failed to upload backup');
      }
    } catch (err: any) {
      sonner.dismissAll();
      sonner.error(err.message || 'Upload failed');
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Card className="p-5 border border-neutral-200 dark:border-white/[0.08] bg-white dark:bg-surface shadow-none rounded-md space-y-4 text-[13px] tracking-[-0.01em]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-neutral-200 dark:border-white/[0.08] pb-3">
        <div className="flex items-center gap-2.5">
          <Cloud className="w-5 h-5 text-cyan-500 shrink-0" />
          <div>
            <h3 className="font-semibold text-neutral-900 dark:text-white text-[14px] leading-tight">
              Automated Cloud Backup (Supabase)
            </h3>
            <p className="text-neutral-500 dark:text-neutral-400 text-[11px] font-mono mt-0.5">
              Root Admin Only • Encrypted DB Snapshot • {config.includeImages ? 'With Photos (ZIP)' : 'Zero Images'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <ToggleSwitch
            checked={config.enabled}
            onChange={handleToggleEnabled}
            label={config.enabled ? 'Enabled' : 'Disabled'}
            size="sm"
          />
        </div>
      </div>

      <p className="text-neutral-500 dark:text-neutral-400 leading-relaxed text-[12px]">
        Automatically uploads an encrypted snapshot of your local SQLite database to your private Supabase bucket (<code className="font-mono text-[11px] bg-neutral-100 dark:bg-white/[0.06] px-1 py-0.5 rounded">pos-backups</code>). Keeps business data and ledger rows secure across device reinstalls.
      </p>

      {/* Settings Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
        <div>
          <label className="block text-[12px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
            Backup Frequency
          </label>
          <div className="flex items-center gap-1.5">
            {(['daily', 'weekly', 'monthly'] as CloudBackupFrequency[]).map((freq) => (
              <button
                key={freq}
                type="button"
                onClick={() => handleFrequencyChange(freq)}
                className={`h-8 px-3 rounded-md text-[12px] capitalize transition-colors border ${
                  config.frequency === freq
                    ? 'bg-emerald-500/10 border-emerald-600 text-emerald-700 dark:text-emerald-400 font-semibold'
                    : 'border-neutral-200 dark:border-white/[0.08] text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
                }`}
              >
                {freq}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-[12px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
            Last Backup Status
          </label>
          <div className="flex items-center gap-2">
            {config.lastBackupStatus === 'success' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 rounded text-[11px] font-medium font-mono">
                <CheckCircle2 className="w-3 h-3" />
                Success ({((config.lastBackupSize || 0) / 1024).toFixed(1)} KB)
              </span>
            )}
            {config.lastBackupStatus === 'failed' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 rounded text-[11px] font-medium font-mono">
                <AlertTriangle className="w-3 h-3" />
                Failed
              </span>
            )}
            {config.lastBackupStatus === 'idle' && (
              <span className="text-[12px] text-neutral-400 font-mono">No backup taken yet</span>
            )}
            {config.lastBackupAt && (
              <span className="text-[11px] text-neutral-500 font-mono">
                {formatAppDateTime(new Date(config.lastBackupAt))}
              </span>
            )}
          </div>
          {config.lastBackupError && (
            <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 font-mono leading-tight">
              {config.lastBackupError}
            </p>
          )}
        </div>
      </div>

      {/* Include Product Images Toggle */}
      <div className="flex items-center justify-between p-3 rounded-md bg-neutral-50 dark:bg-white/[0.02] border border-neutral-200 dark:border-white/[0.06]">
        <div>
          <span className="font-medium text-neutral-800 dark:text-neutral-200 text-[12px] block">
            Include Product Photos in Cloud Backup
          </span>
          <span className="text-[11px] text-neutral-500 dark:text-neutral-400 block mt-0.5">
            Bundles product images into a ZIP archive alongside SQLite data. Recommended for single-terminal setups to enable full photo restoration.
          </span>
        </div>
        <ToggleSwitch
          checked={config.includeImages}
          onChange={handleToggleIncludeImages}
          label="Include Photos"
          size="sm"
        />
      </div>

      <div className="max-w-md">
        <label className="block text-[12px] font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
          Backup Password (optional)
        </label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Leave blank to use this device's random secret"
          className="w-full h-8 px-3 rounded bg-neutral-50 dark:bg-app border border-neutral-200 dark:border-white/[0.08] text-[13px] text-neutral-900 dark:text-white focus:outline-none focus:border-primary"
        />
        <p className="text-[11px] text-neutral-500 mt-1">
          Set a password to restore this backup on another device (min 4 characters). Blank uses a device-local random secret.
        </p>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-3 border-t border-neutral-200 dark:border-white/[0.08]">
        <p className="text-[11px] text-neutral-400 font-mono">
          Target Bucket: <code className="text-neutral-600 dark:text-neutral-300">pos-backups</code>
        </p>

        <Button
          size="sm"
          variant="primary"
          disabled={isUploading}
          onClick={handleBackupNow}
          className="bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center gap-1.5 w-full sm:w-auto shrink-0"
          icon={isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
        >
          {isUploading ? 'Uploading...' : 'Backup to Cloud Now'}
        </Button>
      </div>
    </Card>
  );
}
