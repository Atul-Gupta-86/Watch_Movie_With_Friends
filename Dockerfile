FROM node:22-alpine AS builder
WORKDIR /app

# Build React frontend
COPY frontend/package.json ./frontend/
RUN cd frontend && npm install
COPY frontend/ ./frontend/
RUN cd frontend && npm run build

# Build Node/TypeScript backend
COPY backend/package.json ./backend/
RUN cd backend && npm install
COPY backend/tsconfig.json ./backend/
COPY backend/src/ ./backend/src/
RUN cd backend && npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY backend/package.json ./backend/
RUN cd backend && npm install --omit=dev

COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/frontend/dist ./frontend/dist

USER node
EXPOSE 8000

CMD ["node", "backend/dist/server.js"]
