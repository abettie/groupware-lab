variable "account_id" {
  description = "この環境の AWS アカウント ID"
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id は 12 桁の数字にする。"
  }
}

variable "domain" {
  description = "アプリを公開する subdomain。メールの送信元にも使う。"
  type        = string
  nullable    = false

  validation {
    condition = (
      length(var.domain) <= 253 &&
      can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.){2,}[a-z]([a-z0-9-]{0,61}[a-z0-9])?$", var.domain))
    )
    error_message = "domain は、gw.example.com のような小文字の subdomain にする。"
  }
}
