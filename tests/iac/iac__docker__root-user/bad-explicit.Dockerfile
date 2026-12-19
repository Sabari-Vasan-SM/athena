FROM python:3.12-slim
RUN useradd --create-home app
USER app
RUN pip install --user flask
# ruleid: iac/docker/root-user
USER root:root
CMD ["python", "-m", "flask", "run"]
