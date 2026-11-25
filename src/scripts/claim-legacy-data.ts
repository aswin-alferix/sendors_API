/**
 * One-off: hand the data the old Next.js routes saved under the placeholder
 * user "demo-user" to a real account.
 *
 *   npm run claim:legacy -- you@company.com            # dry run: counts only
 *   npm run claim:legacy -- you@company.com --apply    # do it
 *
 * Also converts the old ISO-string timestamps to real dates so sorting works.
 * Safe to re-run: it only touches rows still owned by "demo-user".
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { AppModule } from '../app.module';
import { UsersService } from '../users/users.service';

const LEGACY_USER_ID = 'demo-user';
const COLLECTIONS = ['contacts', 'templates', 'signatures', 'emails'];
const DATE_FIELDS = ['createdAt', 'updatedAt', 'sentAt', 'scheduledAt'];

/** Aggregation-pipeline update: string → Date where the field is a string; untouched otherwise. */
function toDatePipeline() {
  const set: Record<string, unknown> = {};
  for (const f of DATE_FIELDS) {
    set[f] = {
      $cond: [
        { $eq: [{ $type: `$${f}` }, 'string'] },
        { $toDate: `$${f}` },
        `$${f}`,
      ],
    };
  }
  return [{ $set: set }];
}

async function main() {
  const logger = new Logger('ClaimLegacyData');
  const args = process.argv.slice(2);
  const email = args.find((a) => !a.startsWith('--'));
  const apply = args.includes('--apply');
  if (!email) {
    logger.error('Usage: npm run claim:legacy -- <your-email> [--apply]');
    process.exitCode = 1;
    return;
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const user = await app.get(UsersService).findByEmail(email);
    if (!user) {
      logger.error(
        `No account for ${email}. Sign up in Sendora first, then re-run this.`,
      );
      process.exitCode = 1;
      return;
    }
    const userId = user._id.toString();
    const db = app.get<Connection>(getConnectionToken()).db!;

    for (const name of COLLECTIONS) {
      const col = db.collection(name);
      const count = await col.countDocuments({ userId: LEGACY_USER_ID });
      if (!apply) {
        logger.log(`${name}: ${count} row(s) would move to ${email}`);
        continue;
      }
      if (count === 0) {
        logger.log(`${name}: nothing to move`);
        continue;
      }
      // Fix timestamps first (while the legacy rows are easy to select), then reassign.
      await col.updateMany({ userId: LEGACY_USER_ID }, toDatePipeline());
      const res = await col.updateMany(
        { userId: LEGACY_USER_ID },
        { $set: { userId } },
      );
      logger.log(`${name}: moved ${res.modifiedCount} row(s) to ${email}`);
    }
    if (!apply) logger.log('Dry run only. Add --apply to make the changes.');
  } finally {
    await app.close();
  }
}

void main();
