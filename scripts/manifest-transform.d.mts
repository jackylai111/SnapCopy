export interface FirefoxManifest {
  manifest_version: number;
  name: string;
  version: string;
  description: string;
  permissions: string[];
  optional_host_permissions?: string[];
  content_security_policy?: {
    extension_pages?: string;
  };
  background: {
    scripts: string[];
    type: 'module';
  };
  browser_specific_settings: {
    gecko: {
      id: string;
      strict_min_version: string;
      data_collection_permissions: {
        required: string[];
      };
    };
  };
  [key: string]: unknown;
}

export function buildFirefoxManifest(chromeManifest: Record<string, unknown>): FirefoxManifest;
