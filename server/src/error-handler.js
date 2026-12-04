function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    next(error);
    return;
  }

  const payloadTooLarge = error.type === "entity.too.large";
  const statusCode = payloadTooLarge ? 413 : error.statusCode || 500;
  const errorCode = payloadTooLarge ? "payload_too_large" : error.code || "internal_error";
  let details;

  if (error.code === "invalid_request" && error.message) {
    try {
      details = JSON.parse(error.message);
    } catch {
      details = undefined;
    }
  }

  res.status(statusCode).json({
    error: errorCode,
    ...(details ? { details } : {}),
  });
}

module.exports = {
  errorHandler,
};
