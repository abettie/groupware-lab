variable "identifier" {
  type = string
}

variable "engine_version" {
  type = string
}

variable "instance_class" {
  type = string
}

variable "allocated_storage" {
  type = number
}

variable "db_subnet_group_name" {
  description = "null は default の VPC に置く。指定を忘れないように、既定値は持たない。"
  type        = string
}

variable "vpc_security_group_ids" {
  description = "null は default の security group を使う。"
  type        = list(string)
}

variable "backup_retention_days" {
  type = number

  validation {
    condition     = !var.deletion_protection || var.backup_retention_days >= 1
    error_message = "削除を保護する DB は、backup を 1 日以上残す。"
  }
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "skip_final_snapshot" {
  type    = bool
  default = false
}

variable "master_username" {
  type    = string
  default = "gwmaster"
}
