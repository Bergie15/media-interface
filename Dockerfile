FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV MEDIA_CONFIG=/config/config.json MEDIA_CACHE=/config/cache
EXPOSE 8080
CMD ["node", "server/index.js"]
