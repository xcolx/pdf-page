# Installs PDF.js and pdf-lib at the versions pinned in package-lock.json and
# copies the files the page loads. The page itself is plain HTML, CSS and
# JavaScript.
FROM node:24-alpine AS libs
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN set -eu; \
    out=/out/lib; pdfjs=node_modules/pdfjs-dist; pdflib=node_modules/@cantoo/pdf-lib; \
    mkdir -p "$out/wasm" "$out/licenses"; \
    cp "$pdfjs/build/pdf.min.mjs" "$pdfjs/build/pdf.worker.min.mjs" "$out/"; \
    cp -r "$pdfjs/cmaps" "$pdfjs/standard_fonts" "$pdfjs/iccs" "$out/"; \
    cp "$pdfjs/wasm/openjpeg.wasm" "$pdfjs/wasm/jbig2.wasm" "$pdfjs/wasm/qcms_bg.wasm" "$out/wasm/"; \
    cp "$pdflib/dist/pdf-lib.esm.min.js" "$out/"; \
    cp "$pdfjs/LICENSE" "$out/licenses/pdfjs-LICENSE"; \
    for f in "$pdfjs"/wasm/LICENSE_*; do cp "$f" "$out/licenses/pdfjs-$(basename "$f")"; done; \
    cp "$pdflib/LICENSE.md" "$out/licenses/pdf-lib-LICENSE.md"

FROM nginx:1.30.8-alpine
COPY nginx.conf /etc/nginx/nginx.conf
COPY src/ /usr/share/nginx/html/
COPY --from=libs /out/lib /usr/share/nginx/html/lib
# nginx's own user, so the container never runs as root. Port 8080, since a
# non-root process can't bind 80.
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/ || exit 1
