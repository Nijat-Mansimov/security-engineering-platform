# syntax=docker/dockerfile:1
# Build context: repository root (needs ./converter and ./apps/converter).
FROM python:3.13-slim-bookworm AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
WORKDIR /src
COPY converter/ converter/
COPY apps/converter/ apps/converter/
RUN pip install ./converter ./apps/converter

FROM python:3.13-slim-bookworm AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/venv/bin:$PATH
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin app
COPY --from=build /opt/venv /opt/venv
# pip (with its vendored urllib3/msgpack/setuptools) is a build-time tool only.
RUN rm -rf /usr/local/lib/python3.13/site-packages/pip /usr/local/lib/python3.13/site-packages/pip-*.dist-info \
      /usr/local/lib/python3.13/site-packages/setuptools* /usr/local/lib/python3.13/site-packages/wheel* \
      /usr/local/bin/pip /usr/local/bin/pip3 /usr/local/bin/pip3.13 \
      /opt/venv/lib/python3.13/site-packages/pip /opt/venv/lib/python3.13/site-packages/pip-*.dist-info \
      /opt/venv/bin/pip /opt/venv/bin/pip3 /opt/venv/bin/pip3.13
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health/live', timeout=2)"]
CMD ["uvicorn", "--factory", "sep_converter_service.main:create_app", \
     "--host", "0.0.0.0", "--port", "8000", "--no-server-header", "--no-access-log"]
