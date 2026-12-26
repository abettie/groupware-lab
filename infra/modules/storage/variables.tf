variable "bucket_name" {
  type = string
}

variable "require_tls" {
  description = "TLS でない通信を拒否する。local の Floci は HTTP なので false にする。"
  type        = bool
  default     = true
}

variable "force_destroy" {
  type    = bool
  default = false

  validation {
    condition     = !var.deletion_protection || !var.force_destroy
    error_message = "削除を保護する bucket は、中身ごと消せるようにしない。"
  }
}

variable "deletion_protection" {
  type    = bool
  default = true
}
