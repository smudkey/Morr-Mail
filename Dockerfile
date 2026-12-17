FROM node:24-alpine AS web
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY src src
COPY public public
COPY index.html tsconfig.json vite.config.ts ./
RUN npm run build
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN apt-get update && apt-get install -y --no-install-recommends pst-utils
RUN pip install --no-cache-dir -r requirements.txt
COPY server server
COPY --from=web /app/dist dist
COPY public public
ENV NAS_DATA=/data PYTHONDONTWRITEBYTECODE=1
EXPOSE 8787
CMD ["python","-m","uvicorn","server.main:app","--host","0.0.0.0","--port","8787","--no-proxy-headers","--no-access-log"]
