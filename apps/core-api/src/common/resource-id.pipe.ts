import { Injectable, type PipeTransform } from '@nestjs/common';
import { AppException } from '@nexuscore/service-kit';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Path ids of tenant resources: a malformed id answers exactly like a missing or other-tenant one
 * (404 NOT_FOUND — no existence oracle, API-CONTRACTS §1). Lower-cases the id.
 */
@Injectable()
export class ResourceIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !UUID.test(value))
      throw new AppException('NOT_FOUND', 'The requested resource was not found.');
    return value.toLowerCase();
  }
}
