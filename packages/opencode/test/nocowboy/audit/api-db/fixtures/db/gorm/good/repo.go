package repo

import (
	"gorm.io/gorm"
)

type User struct {
	gorm.Model
	Email string
}

func Save(db *gorm.DB, user User) error {
	return db.Transaction(func(tx *gorm.DB) error {
		return tx.Create(&user).Error
	})
}
