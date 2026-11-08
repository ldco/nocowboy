class AddOrg < ActiveRecord::Migration[7.0]
  def up
    add_column :users, :org_id, :integer
  end
end
