variable "name" {
  description = "policy の名前の先頭に使う"
  type        = string
}

variable "files_bucket_arn" {
  type = string
}

variable "mail_sender_address" {
  type = string
}

variable "mail_configuration_set_arn" {
  type = string
}
