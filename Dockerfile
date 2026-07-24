FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
COPY buyer-agent/package.json buyer-agent/package.json
COPY seller-agent/package.json seller-agent/package.json
COPY shared/package.json shared/package.json
COPY dashboard/package.json dashboard/package.json
RUN npm install
COPY . .
RUN npm run build
CMD ["npm","run","dev"]
