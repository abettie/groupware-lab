variable "endpoint" {
  description = "Floci の endpoint"
  type        = string

  validation {
    condition     = can(regex("^http://127\\.0\\.0\\.1:[0-9]+$", var.endpoint))
    error_message = "実 AWS に接続しないため、endpoint は http://127.0.0.1:<port> だけを許可する。"
  }
}
