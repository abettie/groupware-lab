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
}
