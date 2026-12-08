# PDF tools

A small PDF page: turn PDFs into images and images into a PDF, merge PDFs and
split them. Everything runs in the browser; the server only hands out static
files, so your documents never leave your device.

**Use it at <https://pdf.colinrueegg.com>.**

- **PDF → Images:** every page as PNG or JPEG at 72, 150 or 300 dpi (a ZIP
  for several pages). Password-protected PDFs ask for the password.
- **Images → PDF:** one image per page, sized to the image or fitted on A4 or
  Letter. Upright JPEGs and PNGs are embedded as they are, without
  re-encoding. Takes any image your browser can open (HEIC only in Safari).
- **Merge:** join PDFs in the order you choose.
- **Split:** keep pages like `1-3, 5, 8-` as one PDF, or one PDF per page.

Rendering is done by [PDF.js](https://github.com/mozilla/pdf.js), PDF
building by [pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (the
maintained `@cantoo/pdf-lib` fork). Both are loaded only when a tool needs
them.

## Layout

- `src/index.html`, `src/style.css`, `src/app.js`: the page.
- `package.json`, `package-lock.json`: the pinned library versions.
- `nginx.conf`: serves the files on port 8080.
- `Dockerfile`: installs the libraries, copies the files the page needs and
  builds the nginx image.

## Run it

```bash
docker build -t pdf-page .
docker run --rm -p 8080:8080 --read-only --tmpfs /tmp --cap-drop ALL pdf-page
```

Then open <http://localhost:8080>.

The image runs nginx as its unprivileged user (101) and works with a
read-only root filesystem as long as `/tmp` is writable. It only answers
`GET` and `HEAD` and sends a strict Content Security Policy.

## Updating the libraries

Bump the versions in `package.json`, then refresh the lockfile without
installing Node.js locally:

```bash
docker run --rm -v "$PWD":/w -w /w node:24-alpine npm install --package-lock-only --ignore-scripts
```

## License

MIT, see [LICENSE](LICENSE). PDF.js is under the Apache License 2.0 and
pdf-lib under the MIT License; the image includes their license files.
