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

variable "max_allocated_storage" {
  description = "storage の自動拡張の上限(GB)。null は自動拡張しない。"
  type        = number
  default     = null
}

variable "multi_az" {
  type    = bool
  default = false
}

variable "subnet_ids" {
  description = "null は default の VPC に置く。指定を忘れないように、既定値は持たない。"
  type        = list(string)
}

variable "vpc_security_group_ids" {
  description = "null は default の security group を使う。"
  type        = list(string)
}

variable "backup_retention_days" {
  type = number

  validation {
    condition     = var.backup_retention_days >= 0 && var.backup_retention_days <= 35
    error_message = "backup の保持日数は 0〜35。"
  }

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

  validation {
    condition     = !var.deletion_protection || !var.skip_final_snapshot
    error_message = "削除を保護する DB は、最後の snapshot を省かない。"
  }
}

variable "delete_automated_backups" {
  type    = bool
  default = false

  validation {
    condition     = !var.deletion_protection || !var.delete_automated_backups
    error_message = "削除を保護する DB は、自動 backup を一緒に消さない。"
  }
}

variable "apply_immediately" {
  description = "false は、止まる変更を maintenance window まで待つ"
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "PostgreSQL の log を CloudWatch に残す日数。null は送らない。指定を忘れないように、既定値は持たない。"
  type        = number
}

variable "master_username" {
  type    = string
  default = "gwmaster"
}
