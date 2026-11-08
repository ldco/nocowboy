class UsersController
  def index
    User.includes(:account).where(active: true).each do |user|
      puts user.account
    end
  end
end
