variable "environment" {
  type = string

  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment は dev か prod にする。"
  }
}

variable "account_id" {
  type = string
}
