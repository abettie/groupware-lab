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

variable "cors_allowed_origins" {
  description = "ブラウザーからファイルを送る画面の origin"
  type        = list(string)
  nullable    = false

  validation {
    condition = (
      length(var.cors_allowed_origins) > 0 &&
      alltrue([for o in var.cors_allowed_origins : can(regex("^https?://[a-z0-9.-]+(:[0-9]+)?$", o))])
    )
    error_message = "cors_allowed_origins は、* と path のない http(s)://host[:port] を 1 件以上指定する。"
  }

  validation {
    condition     = !var.require_tls || alltrue([for o in var.cors_allowed_origins : startswith(o, "https://")])
    error_message = "TLS を強制する bucket の origin は https にする。"
  }
}
