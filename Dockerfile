FROM node:24-alpine AS builder

WORKDIR /app

# Install dependencies
RUN npm install -g pnpm@latest
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy the rest of the application code
COPY prisma ./prisma
COPY prisma7.config.ts ./

COPY . .

RUN pnpm prisma generate

RUN pnpm build

FROM node:24-alpine AS production

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/pnpm-lock.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/generated ./generated
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma7.config.ts ./prisma7.config.ts

ENV NODE_ENV=production

EXPOSE 3000

CMD ["npm", "run", "start:prod"]






