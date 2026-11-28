# syntax=docker/dockerfile:1

FROM ruby:3.3-alpine AS jekyll
ARG GITHUB_PAGES_VERSION=232
ENV BUNDLE_GEMFILE=/opt/jekyll/Gemfile
RUN apk add --no-cache build-base \
  && mkdir -p /opt/jekyll \
  && printf '%s\n' \
    'source "https://rubygems.org"' \
    "gem \"github-pages\", \"${GITHUB_PAGES_VERSION}\", group: :jekyll_plugins" \
    'gem "webrick"' \
    > /opt/jekyll/Gemfile \
  && bundle install
WORKDIR /site
EXPOSE 4000
CMD ["bundle", "exec", "jekyll", "serve", "--host", "0.0.0.0", "--watch", "--force_polling", "--destination", "/tmp/_site"]

FROM jekyll AS build
ENV JEKYLL_ENV=production
COPY . .
RUN bundle exec jekyll build --destination /tmp/_site

FROM node:26-alpine AS test
WORKDIR /app
COPY js/ js/
COPY tests/ tests/
CMD ["node", "--test", "tests/*.test.cjs"]

FROM node:26-alpine AS format
ARG PRETTIER_VERSION=3.10.1
RUN npm install -g "prettier@${PRETTIER_VERSION}"
WORKDIR /work
ENTRYPOINT ["prettier"]
CMD ["--write", "**/*.{js,cjs,html,css}"]

FROM nginxinc/nginx-unprivileged:alpine AS web
COPY --from=build /tmp/_site/ /usr/share/nginx/html/
EXPOSE 8080
