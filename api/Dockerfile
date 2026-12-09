# Dockerfile -- rv-api (the REST service and the pages of the appointments) in a container. The jar is
# built before (./mvnw package: k3s/ship.sh does it), so the image only adds a Java runtime. Its settings: the
# environment (k3s/rv-api.yaml); no password, no key in the image.
FROM eclipse-temurin:17-jre-jammy
RUN useradd --system --no-create-home --shell /usr/sbin/nologin rv
WORKDIR /app
COPY target/rv-api.jar /app/rv-api.jar
ENV RV_API_BIND=0.0.0.0 \
    RV_API_PORT=8096
EXPOSE 8096
USER rv
# healthy: its /api/health answers (the service and its database)
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/8096 && printf "GET /api/health HTTP/1.0\r\n\r\n" >&3 && grep -q "\"ok\":true" <&3'
ENTRYPOINT ["java", "-Xmx512m", "-jar", "/app/rv-api.jar"]
