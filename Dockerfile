# Giai đoạn build: cài dependencies và biên dịch API thành artifact trong dist.
FROM node:24-alpine AS builder
WORKDIR /app
# Tách manifest để Docker có thể cache bước cài dependencies khi source đổi.
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Giai đoạn runtime: chỉ cài dependencies production và chạy artifact đã build.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
# Chỉ đưa JavaScript đã biên dịch sang image chạy production.
COPY --from=builder /app/dist ./dist
# Cổng mặc định đồng bộ với PORT của API; runtime vẫn có thể cấp PORT khác.
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
# Khởi chạy entrypoint HTTP mới của Core API.
CMD ["node", "dist/bootstrap/api/main.js"]
