/** Storage for rendered invoice PDFs. MinIO/S3 is a stub, so the default adapter is a local directory. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export interface InvoicePdfStore {
  /** Overwrites any existing object at `key` (idempotent). */
  put(key: string, bytes: Buffer): Promise<void>;
}

/** Read side (API process). Separate from `InvoicePdfStore` so write-only stores (worker tests) stay valid. */
export interface InvoicePdfReader {
  /** null when nothing is stored under `key`. */
  get(key: string): Promise<Buffer | null>;
}

export const invoicePdfKey = (organizationId: string, invoiceId: string): string =>
  `invoices/${organizationId}/${invoiceId}.pdf`;

export class LocalInvoicePdfStore implements InvoicePdfStore, InvoicePdfReader {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const path = resolve(join(this.root, key));
    if (!path.startsWith(this.root + sep)) throw new Error('invalid storage key');
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, path); // atomic overwrite
  }

  async get(key: string): Promise<Buffer | null> {
    const path = resolve(join(this.root, key));
    if (!path.startsWith(this.root + sep)) throw new Error('invalid storage key');
    try {
      return await readFile(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }
}
