# Python image. Outside the npm workspace: this Lambda is not a Node package.
#
# The base image is pinned by digest. BuildKit keys a stage's cache on the
# base image it resolved, so a floating tag would invalidate the pip install
# layer the day AWS republished it. Bump the digest deliberately when
# refreshing the base image.
ARG LAMBDA_PYTHON_BASE=public.ecr.aws/lambda/python:3.11@sha256:0140f355eecd3de698dac44b989644e37ac1eb0638859eb1183f77763f6b2157

FROM --platform=linux/amd64 ${LAMBDA_PYTHON_BASE}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /var/task

COPY requirements.txt ./
RUN python -m pip install --upgrade pip && pip install --no-cache-dir -r requirements.txt

# Keep this explicit list in sync with local Python imports used by lambda_handler.py.
COPY subdivide.py lambda_handler.py points.py raster.py lines.py geometry_utils.py overlay_engine_access_token.py ./

# Lambda entrypoint (module.function)
CMD ["lambda_handler.handler"]


