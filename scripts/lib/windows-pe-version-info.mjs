import { NtExecutable, NtExecutableResource, Resource } from 'resedit';

/** Read application identity from the version tables advertised by a PE resource. */
export function readWindowsPeVersionInfo(bytes) {
  const executable = NtExecutable.from(bytes, { ignoreCert: true });
  const { entries } = NtExecutableResource.from(executable);
  return Resource.VersionInfo.fromEntries(entries).flatMap(resource =>
    resource.getAvailableLanguages().map(translation => {
      const { ProductName, ProductVersion, FileVersion } = resource.getStringValues(translation);
      return { product: ProductName, version: ProductVersion, file: FileVersion };
    }));
}
