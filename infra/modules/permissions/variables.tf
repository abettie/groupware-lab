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

variable "restrict_mail_sender" {
  description = "メールの送信を identity と送信元の条件で絞る。Floci は resource と条件を評価できないので local だけ false"
  type        = bool
  default     = true
}

variable "restrict_multipart_upload" {
  description = "分割送信の開始と part の許可を条件で絞る。Floci は条件を評価できず開始を拒否するので local だけ false"
  type        = bool
  default     = true
}
