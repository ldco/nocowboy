package repo

import (
	"fmt"

	"gorm.io/gorm"
)

type User struct {
	gorm.Model
	Email string
}

func Load(db *gorm.DB, ids []int) {
	for _, id := range ids {
		var user User
		db.Where("id = ?", id).Find(&user)
	}
}

func Raw(db *gorm.DB, name string) {
	db.Exec(fmt.Sprintf("DELETE FROM users WHERE email = '%s'", name))
}

func Touch(db *gorm.DB, user User) {
	db.Create(&user)
	db.Delete(&user)
}
