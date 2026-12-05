import { MOBI } from '../vendor/foliate/mobi.js';

export async function openMobi(file, detection) {
  const { unzlibSync } = await import('../vendor/foliate/vendor/fflate.js');
  const book = await new MOBI({ unzlib: unzlibSync }).open(file);
  const headerVersion = Number(book.mobi?.headers?.mobi?.version) || 6;
  const version = headerVersion >= 8 ? 'kf8' : 'mobi-6';
  return {
    book,
    format: {
      ...detection,
      format: 'mobi',
      version,
      packageVersion: `mobi-${headerVersion}`,
      mediaType: detection?.mediaType || 'application/x-mobipocket-ebook',
      extension: detection?.extension || '.mobi',
      label: version === 'kf8' ? 'Kindle KF8' : `MOBI ${headerVersion}`,
    },
  };
}
