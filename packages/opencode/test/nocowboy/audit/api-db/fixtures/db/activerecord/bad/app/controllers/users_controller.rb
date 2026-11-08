class UsersController
  def index
    User.where(active: true).each do |user|
      account = Account.find_by(user_id: user.id)
      puts account
    end
  end

  def export(email)
    User.find_by_sql("SELECT * FROM users WHERE email = '#{email}'")
  end
end
