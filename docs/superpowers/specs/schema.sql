-- JD-vision-annotation MariaDB schema (reference dump; Prisma is source of migrations)
-- Database: jd_vision

CREATE TABLE IF NOT EXISTS users (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin', 'manager', 'annotator', 'reviewer', 'viewer') NOT NULL DEFAULT 'annotator',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS label_groups (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL UNIQUE,
  description TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS labels (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  group_id INT NOT NULL,
  name VARCHAR(64) NOT NULL,
  color VARCHAR(16) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY labels_group_id_name_key (group_id, name),
  CONSTRAINT labels_group_id_fkey FOREIGN KEY (group_id) REFERENCES label_groups(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS projects (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  description TEXT NULL,
  tools TEXT NOT NULL,
  label_group_id INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX projects_label_group_id_idx (label_group_id),
  CONSTRAINT projects_label_group_id_fkey FOREIGN KEY (label_group_id) REFERENCES label_groups(id)
);

CREATE TABLE IF NOT EXISTS images (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id INT NOT NULL,
  filename VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  path VARCHAR(512) NOT NULL,
  width INT NOT NULL DEFAULT 0,
  height INT NOT NULL DEFAULT 0,
  status ENUM('pending', 'in_progress', 'submitted', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  assigned_to_id INT NULL,
  reviewed_by_id INT NULL,
  reject_reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX images_project_id_status_idx (project_id, status),
  CONSTRAINT images_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT images_assigned_to_id_fkey FOREIGN KEY (assigned_to_id) REFERENCES users(id),
  CONSTRAINT images_reviewed_by_id_fkey FOREIGN KEY (reviewed_by_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS annotations (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  image_id INT NOT NULL,
  label_id INT NULL,
  user_id INT NULL,
  type ENUM('classification', 'bbox', 'polygon', 'brush') NOT NULL,
  geometry LONGTEXT NOT NULL,
  mask_path VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX annotations_image_id_idx (image_id),
  CONSTRAINT annotations_image_id_fkey FOREIGN KEY (image_id) REFERENCES images(id) ON DELETE CASCADE,
  CONSTRAINT annotations_label_id_fkey FOREIGN KEY (label_id) REFERENCES labels(id) ON DELETE SET NULL,
  CONSTRAINT annotations_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS datasets (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  description TEXT NULL,
  label_group_id INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX datasets_label_group_id_idx (label_group_id),
  CONSTRAINT datasets_label_group_id_fkey FOREIGN KEY (label_group_id) REFERENCES label_groups(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS dataset_items (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  dataset_id INT NOT NULL,
  source_image_id INT NULL,
  source_project_id INT NULL,
  image_path VARCHAR(512) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  width INT NOT NULL DEFAULT 0,
  height INT NOT NULL DEFAULT 0,
  annotations_json LONGTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY dataset_items_dataset_id_source_image_id_key (dataset_id, source_image_id),
  INDEX dataset_items_dataset_id_idx (dataset_id),
  CONSTRAINT dataset_items_dataset_id_fkey FOREIGN KEY (dataset_id) REFERENCES datasets(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS train_nodes (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  host VARCHAR(255) NOT NULL,
  port INT NOT NULL DEFAULT 22,
  username VARCHAR(64) NOT NULL,
  remote_dir VARCHAR(128) NOT NULL DEFAULT 'AItrain',
  status ENUM('unknown', 'online', 'offline', 'busy') NOT NULL DEFAULT 'unknown',
  last_seen_at DATETIME(3) NULL,
  last_error TEXT NULL,
  meta_json TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX train_nodes_host_port_username_idx (host, port, username)
);

CREATE TABLE IF NOT EXISTS train_jobs (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  node_id INT NOT NULL,
  dataset_id INT NOT NULL,
  created_by_id INT NULL,
  status ENUM('pending', 'syncing', 'running', 'cancelling', 'succeeded', 'failed', 'cancelled') NOT NULL DEFAULT 'pending',
  params_json TEXT NOT NULL,
  progress_json TEXT NULL,
  log_tail LONGTEXT NULL,
  artifact_path VARCHAR(512) NULL,
  error TEXT NULL,
  archived_at DATETIME(3) NULL,
  archive_note TEXT NULL,
  started_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL,
  INDEX train_jobs_node_id_status_idx (node_id, status),
  INDEX train_jobs_dataset_id_idx (dataset_id),
  INDEX train_jobs_status_idx (status),
  INDEX train_jobs_archived_at_idx (archived_at),
  CONSTRAINT train_jobs_node_id_fkey FOREIGN KEY (node_id) REFERENCES train_nodes(id) ON DELETE RESTRICT
);
