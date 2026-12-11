# Canvas Notes in a container. How to use it: docs/docker.md
#
# Node 26 is the version in active long-term support until October 2027. The image is
# built for Intel/AMD and ARM computers alike (a Raspberry Pi, a Mac, a NAS, a server).
FROM node:26-alpine

LABEL org.opencontainers.image.title="Canvas Notes" \
      org.opencontainers.image.description="Notes on a near-infinite canvas, kept as plain Markdown files." \
      org.opencontainers.image.source="https://github.com/dok9612/canva_notes" \
      org.opencontainers.image.documentation="https://github.com/dok9612/canva_notes/blob/main/docs/docker.md" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
COPY package.json server.js LICENSE THIRD_PARTY.md ./
COPY lib ./lib
COPY public ./public
COPY docker/check-folder.js ./docker/

# The notes folder belongs to the user the app runs as, and so does a new Docker volume
# put there. The app's own files stay with root: any user can read them, none can change them.
RUN mkdir /notes && chown node:node /notes && chmod -R a+rX /app

# HOST: listen on every address inside the container. Who can reach it from outside is
# decided by how the port is published (see compose.yaml).
# NOTES_WATCH: watch the folders one by one. On Linux, Node's way of watching a whole tree
# stops the app when a folder turns up that it may not read.
ENV HOST=0.0.0.0 \
    PORT=4747 \
    STRICT_PORT=1 \
    NOTES_DIR=/notes \
    NOTES_WATCH=folders \
    CANVAS_NOTES_CONTAINER=1

# The image's "node" user, by number so that Kubernetes can tell it is not root.
USER 1000:1000

VOLUME /notes
EXPOSE 4747

# wget comes with Alpine. "-Y off" keeps it away from a proxy that Docker may have been told
# to use, and 127.0.0.1 is used because "localhost" can mean ::1 in here.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -Y off -T 4 -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

# The app is the container's first process, so `docker stop` reaches it directly: it
# finishes what it is saving and leaves at once.
CMD ["node", "-r", "./docker/check-folder.js", "server.js"]
