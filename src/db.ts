import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

export function database(connectionString: string) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
